import test from "node:test";
import assert from "node:assert/strict";
import { runPipeline } from "../src/pipeline.ts";
import { AnalyticsStore, loadRecordsWithSource } from "../src/storage.ts";
import { DEFAULT_FETCH_BUDGET, DEFAULT_SHARDS, getInstrument, shardUniverse } from "../src/config/index.ts";
import type { Env } from "../src/types.ts";
import { walk } from "./helpers.ts";

/**
 * パイプラインを外部ネットワーク無しで通す。
 *  - Yahoo chart は決定論的な系列を返す偽物
 *  - crumb / RSS / AI は全部失敗させる (失敗しても分析が出ることの確認を兼ねる)
 *  - 1 銘柄だけ **わざと別通貨** を返し、通貨照合で捨てられることを確かめる
 */

const MISMATCH_SYMBOL = "7203.T";

class MapStorage {
  data = new Map<string, unknown>();
  async get(k: string | string[]) {
    if (Array.isArray(k)) {
      const m = new Map<string, unknown>();
      for (const key of k) if (this.data.has(key)) m.set(key, this.data.get(key));
      return m;
    }
    return this.data.get(k);
  }
  async put(k: string | Record<string, unknown>, v?: unknown) {
    if (typeof k === "string") this.data.set(k, v);
    else for (const [key, val] of Object.entries(k)) this.data.set(key, val);
  }
  async delete(k: string | string[]) {
    if (Array.isArray(k)) return k.filter((key) => this.data.delete(key)).length;
    return this.data.delete(k);
  }
  async list(opts: { prefix?: string }) {
    const m = new Map<string, unknown>();
    for (const [k, v] of this.data) if (!opts.prefix || k.startsWith(opts.prefix)) m.set(k, v);
    return m;
  }
}

function seedOf(symbol: string): number {
  let h = 0;
  for (const c of symbol) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return h;
}

let externalFetches = 0;

function chartResponse(symbol: string): Response {
  const inst = getInstrument(symbol);
  const closes = walk(320, seedOf(symbol));
  const t0 = 1_700_000_000;
  const body = {
    chart: {
      result: [{
        meta: {
          symbol,
          shortName: symbol,
          currency: symbol === MISMATCH_SYMBOL ? "USD" : inst?.currency ?? "USD",
        },
        timestamp: closes.map((_, i) => t0 + i * 86400),
        indicators: {
          quote: [{ open: closes, high: closes, low: closes, close: closes, volume: closes.map(() => 1000) }],
          adjclose: [{ adjclose: closes }],
        },
      }],
      error: null,
    },
  };
  return new Response(JSON.stringify(body), { status: 200 });
}

const realFetch = globalThis.fetch;
function installFetch() {
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    externalFetches++;
    const url = String(input instanceof Request ? input.url : input);
    const m = /\/v8\/finance\/chart\/([^?]+)/.exec(url);
    if (m) return chartResponse(decodeURIComponent(m[1]));
    return new Response("not found", { status: 404 });
  }) as typeof fetch;
}

function makeEnv(): { env: Env; storage: MapStorage } {
  const storage = new MapStorage();
  const store = new AnalyticsStore({ storage });
  const stub = { fetch: (url: string, init?: RequestInit) => store.fetch(new Request(url, init)) };
  const env = {
    STORE: { idFromName: () => "id", get: () => stub },
    AI: { run: async () => { throw new Error("AI unavailable in test"); } },
    SENTIMENT_MODEL: "test",
    SHARDS: "auto",
    FETCH_BUDGET: String(DEFAULT_FETCH_BUDGET),
  } as unknown as Env;
  return { env, storage };
}

const shardOf = (symbol: string): number =>
  Array.from({ length: DEFAULT_SHARDS }, (_, s) => s).find((s) =>
    shardUniverse(s, DEFAULT_SHARDS).some((i) => i.symbol === symbol)
  )!;

test("パイプライン: 2 シャード回すと両方の銘柄が残り、予算内に収まる", async (t) => {
  installFetch();
  t.after(() => { globalThis.fetch = realFetch; });
  const { env, storage } = makeEnv();

  // A: S&P 500 (米国のベンチマーク) を含むシャード
  // B: XLK (米国のセクター代表) を含むシャード — ベンチマークは DO から読み直す必要がある
  // C: 通貨を食い違わせた銘柄を含むシャード — A/B の結果とローテーション点が残るか
  const shardA = shardOf("^GSPC");
  const shardB = shardOf("XLK");
  const shardC = shardOf(MISMATCH_SYMBOL);
  assert.equal(new Set([shardA, shardB, shardC]).size, 3, "テストの前提: 3 つのシャードが別々");

  externalFetches = 0;
  const a = await runPipeline(env, { shard: shardA });
  assert.equal(a.meta.shards, DEFAULT_SHARDS, "SHARDS=auto で自動分割数が使われていない");
  assert.ok(a.meta.fetches <= DEFAULT_FETCH_BUDGET, `予算超過 ${a.meta.fetches}`);
  assert.ok(externalFetches <= 50, `無料枠のサブリクエスト上限を超えた: ${externalFetches}`);
  assert.ok(
    !a.meta.errors.some((e) => e.startsWith("budget-skip:chart:")),
    `価格取得が予算切れで落ちた: ${a.meta.errors.filter((e) => e.startsWith("budget-skip")).join(",")}`
  );
  const symbolsA = shardUniverse(shardA, DEFAULT_SHARDS).map((i) => i.symbol);
  for (const s of symbolsA) assert.ok(a.records[s], `${s} の分析が無い`);

  const b = await runPipeline(env, { shard: shardB });
  // XLK の β/ローテーションは、今回取っていない ^GSPC を DO から読んで計算される
  assert.ok(b.records["XLK"]?.risk.beta != null, "ベンチマークが読み込まれず β が出ていない");
  assert.ok(b.rotation.some((p) => p.symbol === "XLK"), "XLK のローテーション点が出ていない");

  const c = await runPipeline(env, { shard: shardC });
  const symbolsB = shardUniverse(shardB, DEFAULT_SHARDS).map((i) => i.symbol);
  const symbolsC = shardUniverse(shardC, DEFAULT_SHARDS).map((i) => i.symbol);

  // 前のシャードの結果を使い回している (毎回全銘柄を読み直さない設計の確認)
  for (const s of [...symbolsA, ...symbolsB]) assert.ok(c.records[s], `前のシャードの ${s} が消えた`);
  for (const s of symbolsC.filter((x) => x !== MISMATCH_SYMBOL)) assert.ok(c.records[s], `${s} の分析が無い`);
  // 取り直していないセクター代表のローテーション点も残る
  assert.ok(c.rotation.some((p) => p.symbol === "XLK"), "取り直していない XLK のローテーション点が消えた");

  // 通貨が食い違う銘柄は捨てられ、理由が残る
  assert.equal(c.records[MISMATCH_SYMBOL], undefined, "通貨の合わない系列が採用された");
  assert.ok(c.meta.errors.some((e) => e.startsWith(`currency-mismatch:${MISMATCH_SYMBOL}`)));

  // 保存形式: 束ねた records:v2 だけ。旧形式の rec: は作らない
  assert.equal([...storage.data.keys()].filter((k) => k.startsWith("rec:")).length, 0);
  const stored = await loadRecordsWithSource(env);
  assert.equal(stored.legacy, false);
  assert.equal(Object.keys(stored.records).length, Object.keys(c.records).length);
});

/* ---------------- 場中の未確定バー ---------------- */

test("未確定バー: 取引時間中の当日バーだけを落とす (2026-11-13 の実測値で検査)", async () => {
  const { dropInProgressBar } = await import("../src/datasources/yahoo.ts");
  // SAP.DE: 11-13 08:00 UTC に寄り付き、16:30 UTC に引ける。11:58 UTC に取得した
  const sap = [{ t: 1794470400 }, { t: 1794556800 }];
  const sapRegular = { start: 1794556800, end: 1794587400 };
  const during = dropInProgressBar(sap, sapRegular, 1794571108);
  assert.equal(during.dropped, true);
  assert.equal(during.bars.length, 1, "場中の途中経過を日次バーとして残している");

  // 引けた後に取りに行けば、同じバーは確定値として残す
  const after = dropInProgressBar(sap, sapRegular, sapRegular.end + 60);
  assert.equal(after.dropped, false);
  assert.equal(after.bars.length, 2);

  // AAPL: 取得時点で今日の取引はまだ始まっていない。最後のバーは前日の確定値
  const aapl = [{ t: 1794407400 }, { t: 1794493800 }];
  const pre = dropInProgressBar(aapl, { start: 1794580200, end: 1794603600 }, 1794571108);
  assert.equal(pre.dropped, false, "前日の確定バーを落としている");

  // 取引時間帯が分からなければ何も落とさない (推測で最新バーを捨てない)
  assert.equal(dropInProgressBar(sap, undefined, 1794571108).dropped, false);
  assert.equal(dropInProgressBar(sap, { start: 1794556800 }, 1794571108).dropped, false);
  assert.equal(dropInProgressBar([], sapRegular, 1794571108).dropped, false);
});
