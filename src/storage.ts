import type { Bar, Env, InstrumentRecord, OutlookBoard, Series, Snapshot } from "./types.ts";
import type { YahooSession } from "./datasources/yahoo.ts";

/**
 * 永続化層 — Durable Object (SQLite バックエンド)。
 *
 * `wrangler deploy` だけで自動プロビジョニングされるので、KV のような
 * ネームスペース作成や ID の貼り付けが要らない (無料プラン対応)。
 *
 * 保存を 3 種類に分けているのは、DO ストレージの 1 値あたりのサイズ上限
 * (128 KiB) があるため。全銘柄のレコードを 1 つの JSON にすると軽く超える。
 *   meta:v1      … スナップショットのうち銘柄レコード以外 (集計・レジーム等)
 *   outlook:v1   … セクター見通し (柱の内訳を持つので meta とは分ける)
 *   records:v2   … 全銘柄の分析結果 (分割保存。下記)
 *   bars:<symbol>… 価格系列 (シャード更新なので、取っていない回でも
 *                  相関・ローテーション計算に使えるよう残しておく)
 *
 * 大きな値の分割保存 (kvPutLarge / kvGetLarge):
 *   JSON 文字列を PART_CHARS 文字ずつに切って `<key>#<i>` に置き、`<key>` には
 *   ヘッダ { __large: 2, parts } だけを置く。書き込みは 1 回の DO 呼び出しの
 *   中で済ませるので、読み手が新旧の部品を混ぜて読むことは無い (DO は
 *   ストレージ操作中に他のリクエストを割り込ませない)。
 *
 *   以前は銘柄ごとに `rec:<symbol>` を毎回書き直していた。ユニバースが
 *   ~850 銘柄になると 15 分ごとに 850 行 × 96 回 = 8 万行/日を超え、
 *   DO 無料枠の書き込み行数 (10 万行/日) をほぼ食い潰す。束ねると ~150 行/回。
 *   旧形式 `rec:` は読み込みのフォールバックとしてのみ残し、次の保存で消す。
 */

const META_KEY = "meta:v1";
const OUTLOOK_KEY = "outlook:v1";
const RECORDS_KEY = "records:v2";
const LEGACY_RECORD_PREFIX = "rec:";
const CURSOR_KEY = "cursor:v1";
/**
 * 分割の 1 片の文字数。DO の 1 値は 128 KiB まで。V8 は非 ASCII を含む文字列を
 * 2 バイト/文字で持つので、32,000 文字なら最悪でも 64 KB に収まる。
 */
export const PART_CHARS = 32_000;
const SESSION_KEY = "session:yahoo";

type MetaSnapshot = Omit<Snapshot, "records" | "outlook">;

interface RpcRequest {
  op: "get" | "put" | "putIfAbsent" | "delete" | "list" | "keys" | "mget" | "mput" | "deletePrefix" | "spend" | "draw";
  key?: string;
  keys?: string[];
  prefix?: string;
  value?: unknown;
  /** mput: まとめて書く値 */
  entries?: Record<string, unknown>;
  /** mput: 同じ呼び出しの中で消すキー */
  deletes?: string[];
  /** spend: 足す回数と上限 */
  cost?: number;
  limit?: number;
  /** draw: いまの時刻 (期限の判定) */
  now?: number;
}

/** DO ストレージのうち AnalyticsStore が使う部分 (テストで差し替える) */
export interface StorageLike {
  get(key: string): Promise<unknown>;
  get<T>(keys: string[]): Promise<Map<string, T>>;
  put(key: string, value: unknown): Promise<void>;
  put(entries: Record<string, unknown>): Promise<void>;
  delete(key: string): Promise<boolean>;
  delete(keys: string[]): Promise<number>;
  list<T>(opts: { prefix?: string; startAfter?: string; limit?: number }): Promise<Map<string, T>>;
}

export class AnalyticsStore {
  private storage: StorageLike;

  /** state は DurableObjectState。テストではストレージだけ持つ偽物を渡す */
  constructor(state: { storage: unknown }) {
    this.storage = state.storage as StorageLike;
  }

  async fetch(request: Request): Promise<Response> {
    let req: RpcRequest;
    try {
      req = (await request.json()) as RpcRequest;
    } catch {
      return json({ error: "bad request" }, 400);
    }

    switch (req.op) {
      case "get": {
        const v = await this.storage.get(req.key!);
        return json({ value: v ?? null });
      }
      case "mget": {
        // DO の get は 128 キーまでまとめて引ける。超える場合は分割する。
        const keys = req.keys ?? [];
        const out: Record<string, unknown> = {};
        for (let i = 0; i < keys.length; i += 120) {
          const chunk = keys.slice(i, i + 120);
          const m = await this.storage.get<unknown>(chunk);
          for (const [k, v] of m) out[k] = v;
        }
        return json({ values: out });
      }
      case "put":
        await this.storage.put(req.key!, req.value);
        return json({ ok: true });
      case "putIfAbsent": {
        // The DO input gate serialises the storage read and ensuing write.
        const key = req.key!;
        if (await this.storage.get(key) !== undefined) return json({ written: false });
        await this.storage.put(key, req.value);
        return json({ written: true });
      }
      case "spend": {
        // 読んでから書くまで他の要求は割り込まない (input gate)。同時に来ても上限を超えない。
        const used = Number((await this.storage.get(req.key!)) ?? 0);
        const next = used + (req.cost ?? 1);
        if (next > (req.limit ?? 0)) return json({ ok: false, used });
        await this.storage.put(req.key!, next);
        return json({ ok: true, used: next });
      }
      case "draw": {
        // 回数券から引く。券が無い・切れた・足りないときは、何も書かずに断る
        const pass = (await this.storage.get(req.key!)) as { calls: number; used: number; expiresAt: number } | undefined;
        const left = pass ? pass.calls - pass.used : 0;
        if (!pass) return json({ ok: false, left, reason: "unknown" });
        if ((req.now ?? 0) >= pass.expiresAt) return json({ ok: false, left, reason: "expired" });
        const cost = Math.max(1, req.cost ?? 1);
        if (cost > left) return json({ ok: false, left, reason: "empty" });
        await this.storage.put(req.key!, { ...pass, used: pass.used + cost });
        return json({ ok: true, left: left - cost });
      }
      case "mput": {
        // DO の put/delete は 128 キーまでまとめて渡せる。超える場合は分割する。
        const entries = Object.entries(req.entries ?? {});
        for (let i = 0; i < entries.length; i += 120) {
          await this.storage.put(Object.fromEntries(entries.slice(i, i + 120)));
        }
        const dels = req.deletes ?? [];
        for (let i = 0; i < dels.length; i += 120) {
          await this.storage.delete(dels.slice(i, i + 120));
        }
        return json({ ok: true, written: entries.length, deleted: dels.length });
      }
      case "delete":
        await this.storage.delete(req.key!);
        return json({ ok: true });
      case "deletePrefix": {
        if (!req.prefix) return json({ error: "prefix required" }, 400);
        const keys = [...(await this.storage.list<unknown>({ prefix: req.prefix })).keys()];
        for (let i = 0; i < keys.length; i += 120) {
          await this.storage.delete(keys.slice(i, i + 120));
        }
        return json({ ok: true, deleted: keys.length });
      }
      case "keys": {
        // キー名だけを返す。値を呼び出し側へ運ばないので、大きな名前空間でも軽い。
        // DO 側でも 1,000 件ずつ読み、全件を一度にメモリへ載せない。
        const prefix = req.prefix ?? "";
        const keys: string[] = [];
        let startAfter: string | undefined;
        for (;;) {
          const page = await this.storage.list<unknown>({
            prefix,
            limit: 1000,
            ...(startAfter ? { startAfter } : {}),
          });
          const got = [...page.keys()];
          keys.push(...got);
          if (got.length < 1000) break;
          const last = got[got.length - 1];
          if (last === startAfter) break; // カーソルが進まないストレージで回り続けない
          startAfter = last;
        }
        return json({ keys });
      }
      case "list": {
        const m = await this.storage.list<unknown>({ prefix: req.prefix ?? "" });
        const out: Record<string, unknown> = {};
        for (const [k, v] of m) out[k] = v;
        return json({ values: out });
      }
      default:
        return json({ error: "unknown op" }, 400);
    }
  }
}

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

/* ------------------------------------------------------------------ */
/* クライアント                                                        */
/* ------------------------------------------------------------------ */

function stub(env: Env): DurableObjectStub {
  return env.STORE.get(env.STORE.idFromName("global"));
}

async function rpc<T>(env: Env, body: RpcRequest): Promise<T> {
  const res = await stub(env).fetch("https://store/rpc", {
    method: "POST",
    body: JSON.stringify(body),
  });
  // エラー応答 ({error} の 400 等) を値として読まない。読むと mget の values が空になり、
  // 全分割片が「欠けた」ように見えて CorruptValueError → 破壊的な作り直し、に化けうる (4 回目の検証の指摘)
  if (!res.ok) throw new Error(`store rpc ${body.op}: HTTP ${res.status}`);
  return res.json<T>();
}

export async function kvGet<T>(env: Env, key: string): Promise<T | null> {
  const { value } = await rpc<{ value: T | null }>(env, { op: "get", key });
  return value ?? null;
}

export async function kvPut(env: Env, key: string, value: unknown): Promise<void> {
  await rpc(env, { op: "put", key, value });
}

export async function kvPutIfAbsent(env: Env, key: string, value: unknown): Promise<boolean> {
  const { written } = await rpc<{ written: boolean }>(env, { op: "putIfAbsent", key, value });
  return written;
}

export async function kvDelete(env: Env, key: string): Promise<void> {
  await rpc(env, { op: "delete", key });
}

export async function kvList<T>(env: Env, prefix: string): Promise<Record<string, T>> {
  const { values } = await rpc<{ values: Record<string, T> }>(env, { op: "list", prefix });
  return values ?? {};
}

/** プレフィックスに一致するキー名だけを返す (値は運ばない) */
export async function kvKeys(env: Env, prefix: string): Promise<string[]> {
  const { keys } = await rpc<{ keys?: string[] }>(env, { op: "keys", prefix });
  return keys ?? [];
}

export async function kvMput(
  env: Env,
  entries: Record<string, unknown>,
  deletes: string[] = []
): Promise<void> {
  if (Object.keys(entries).length === 0 && deletes.length === 0) return;
  await rpc(env, { op: "mput", entries, deletes });
}

export async function kvDeletePrefix(env: Env, prefix: string): Promise<number> {
  const { deleted } = await rpc<{ deleted?: number }>(env, { op: "deletePrefix", prefix });
  return deleted ?? 0;
}

/* ---- 大きな値の分割保存 ---- */

interface LargeHeader {
  __large: 2;
  parts: number;
  chars: number;
}

function isLargeHeader(v: unknown): v is LargeHeader {
  return (
    typeof v === "object" && v !== null &&
    (v as { __large?: unknown }).__large === 2 &&
    typeof (v as { parts?: unknown }).parts === "number"
  );
}

const partKey = (key: string, i: number) => `${key}#${i}`;

/** 値を JSON にして分割保存する。前回より片が減ったら余りを同じ呼び出しで消す */
export async function kvPutLarge(env: Env, key: string, value: unknown): Promise<number> {
  const text = JSON.stringify(value);
  const parts = Math.max(1, Math.ceil(text.length / PART_CHARS));
  const prev = await kvGet<unknown>(env, key).catch(() => null);
  const prevParts = isLargeHeader(prev) ? prev.parts : 0;

  const entries: Record<string, unknown> = {};
  for (let i = 0; i < parts; i++) {
    entries[partKey(key, i)] = text.slice(i * PART_CHARS, (i + 1) * PART_CHARS);
  }
  const header: LargeHeader = { __large: 2, parts, chars: text.length };
  entries[key] = header;
  const deletes: string[] = [];
  for (let i = parts; i < prevParts; i++) deletes.push(partKey(key, i));
  await kvMput(env, entries, deletes);
  return parts;
}

/**
 * 分割保存した値を読む。ヘッダでない値がそのまま入っていれば
 * (分割保存を始める前の旧形式) それをそのまま返す。
 */
/** 分割保存の値が壊れている (片の欠け・長さの不一致)。一時的な読み込み失敗とは区別する */
export class CorruptValueError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CorruptValueError";
  }
}

export async function kvGetLarge<T>(env: Env, key: string, opts: { strict?: boolean } = {}): Promise<T | null> {
  const head = await kvGet<unknown>(env, key);
  if (head === null || head === undefined) return null;
  if (!isLargeHeader(head)) return head as T;
  const keys = Array.from({ length: head.parts }, (_, i) => partKey(key, i));
  const got = await kvMget<string>(env, keys);
  let text = "";
  for (const k of keys) {
    const part = got[k];
    // 片が欠けていたら壊れた値を返さない (途中で切れた JSON を読むより null のほうが安全)。
    // strict なら「無い」と「壊れている」を区別して例外にする (読めなかったものを空として扱わない)
    if (typeof part !== "string") {
      if (opts.strict) throw new CorruptValueError(`${key}: 分割片 ${k} が無い (保存値が壊れている)`);
      return null;
    }
    text += part;
  }
  if (text.length !== head.chars) {
    if (opts.strict) throw new CorruptValueError(`${key}: 長さが合わない (${text.length} ≠ ${head.chars})`);
    return null;
  }
  return JSON.parse(text) as T;
}

export async function kvMget<T>(env: Env, keys: string[]): Promise<Record<string, T>> {
  if (keys.length === 0) return {};
  const { values } = await rpc<{ values: Record<string, T> }>(env, { op: "mget", keys });
  return values ?? {};
}

/* ---- 高レベル API ---- */

export async function loadMeta(env: Env): Promise<MetaSnapshot | null> {
  return kvGet<MetaSnapshot>(env, META_KEY);
}

export async function saveMeta(env: Env, meta: MetaSnapshot): Promise<void> {
  await kvPut(env, META_KEY, meta);
}

/**
 * 全銘柄の分析結果を読む。分割保存 (records:v2) が無ければ旧形式 `rec:<symbol>` を読む。
 */
export async function loadRecords(env: Env): Promise<Record<string, InstrumentRecord>> {
  return (await loadRecordsWithSource(env)).records;
}

export async function loadRecordsWithSource(
  env: Env
): Promise<{ records: Record<string, InstrumentRecord>; legacy: boolean }> {
  // strict: 片の欠けたレコードを「空のストア」と誤認すると、保存済みのファンダを上書きで失う (ZERO-024)
  const packed = await kvGetLarge<Record<string, InstrumentRecord>>(env, RECORDS_KEY, { strict: true });
  if (packed) return { records: packed, legacy: false };
  const raw = await kvList<InstrumentRecord>(env, LEGACY_RECORD_PREFIX);
  const out: Record<string, InstrumentRecord> = {};
  for (const [k, v] of Object.entries(raw)) out[k.slice(LEGACY_RECORD_PREFIX.length)] = v;
  return { records: out, legacy: Object.keys(out).length > 0 };
}

/** 全銘柄の分析結果をまとめて保存する。legacy なら旧形式のキーを掃除する */
export async function saveRecords(
  env: Env,
  records: Record<string, InstrumentRecord>,
  opts: { dropLegacy?: boolean } = {}
): Promise<number> {
  const parts = await kvPutLarge(env, RECORDS_KEY, records);
  if (opts.dropLegacy) await kvDeletePrefix(env, LEGACY_RECORD_PREFIX).catch(() => 0);
  return parts;
}

export async function loadOutlook(env: Env): Promise<OutlookBoard | null> {
  return kvGet<OutlookBoard>(env, OUTLOOK_KEY);
}

export async function saveOutlook(env: Env, outlook: OutlookBoard | null): Promise<void> {
  await kvPut(env, OUTLOOK_KEY, outlook);
}

export async function loadSnapshot(env: Env): Promise<Snapshot | null> {
  const meta = await loadMeta(env);
  if (!meta) return null;
  const [records, outlook] = await Promise.all([loadRecords(env), loadOutlook(env)]);
  return { ...meta, outlook, records };
}

/* ---- 価格系列のキャッシュ ---- */

/** [t, o, h, l, c, v] のタプル配列。JSON サイズを 1/3 程度に抑える */
type CompactBar = [number, number, number, number, number, number | null];

interface CachedSeries {
  s: string;
  n: string;
  cur: string;
  src: Series["source"];
  at: string;
  b: CompactBar[];
}

const r4 = (x: number) => Math.round(x * 10000) / 10000;

export async function saveSeries(env: Env, series: Series): Promise<void> {
  const payload: CachedSeries = {
    s: series.symbol,
    n: series.name,
    cur: series.currency,
    src: series.source,
    at: series.fetchedAt,
    // 2 年 (約 504 本) あれば 200日線・52週レンジ・年次リスクが全部計算できる
    b: series.bars.slice(-520).map((b) => [b.t, r4(b.o), r4(b.h), r4(b.l), r4(b.c), b.v] as CompactBar),
  };
  await kvPut(env, `bars:${series.symbol}`, payload);
}

function expand(c: CachedSeries): Series {
  const bars: Bar[] = c.b.map(([t, o, h, l, cl, v]) => ({ t, o, h, l, c: cl, v }));
  return { symbol: c.s, name: c.n, currency: c.cur, bars, source: c.src, fetchedAt: c.at };
}

export async function loadAllSeries(env: Env): Promise<Record<string, Series>> {
  const raw = await kvList<CachedSeries>(env, "bars:");
  const out: Record<string, Series> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (v && Array.isArray(v.b)) out[k.slice(5)] = expand(v);
  }
  return out;
}

export async function loadSeries(env: Env, symbols: string[]): Promise<Record<string, Series>> {
  const raw = await kvMget<CachedSeries>(env, symbols.map((s) => `bars:${s}`));
  const out: Record<string, Series> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (v && Array.isArray(v.b)) out[k.slice(5)] = expand(v);
  }
  return out;
}

/* ---- シャードカーソルと Yahoo セッション ---- */

export async function nextShard(env: Env, shards: number): Promise<number> {
  const cur = (await kvGet<number>(env, CURSOR_KEY)) ?? -1;
  const next = (cur + 1) % Math.max(1, shards);
  await kvPut(env, CURSOR_KEY, next);
  return next;
}

/** crumb セッションは 6 時間キャッシュする (毎回 2 リクエスト使うのは無駄) */
export async function loadSession(env: Env): Promise<YahooSession | null> {
  const s = await kvGet<YahooSession>(env, SESSION_KEY);
  if (!s || !s.crumb || Date.now() - s.obtainedAt > 6 * 3600 * 1000) return null;
  return s;
}

export async function saveSession(env: Env, session: YahooSession): Promise<void> {
  await kvPut(env, SESSION_KEY, session);
}
