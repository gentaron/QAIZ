/**
 * QAIZ × Mathematical-Physics-Lab- × Orbital Eternity: 研究フロンティアの読み取り専用連携。
 *
 * 2 つの姉妹リポジトリが 6 時間ごとに公開する `digest.json`
 * (gentaron.radar-digest/1) を、リクエスト時に取得して検証してから見せる。
 *
 * 守っていること:
 * - 接続先はコードに固定。env・クエリ文字列・応答本文で差し替えられない (SSRF を作らない)
 * - リダイレクトを追わない・HTTPS のみ・サイズ上限・タイムアウト・Content-Type 確認
 * - schema と radar id が両方一致しない応答は「別物」として捨てる (取り違え防止)
 * - items_sha256 を再計算し、途中で切れた・混ざった・書き換わった本文を拒否する
 *   (TLS が守るのは経路だけ。生成側のファイルが壊れていても気付けるようにする)
 * - 本文は外部フィードの写しで「信用しない入力」。長さを切り、制御文字を落とし、URL は https だけ
 * - **市場ファクター・セクター見通し・予測には入れない。** 論文の話題と株価の関係は未検証。
 *   トピックとセクターの対応表も作らない (符号も因果も決められないため)
 */

export const FRONTIER_SCHEMA = "gentaron.radar-digest/1";
export const FRONTIER_STALE_AFTER_MS = 30 * 60 * 60 * 1000; // 6 時間ごとの更新が 4 回以上止まったら鮮度注意
const MAX_BODY_BYTES = 128_000;
const MAX_ITEMS = 30;

export interface FrontierSourceDef {
  /** QAIZ 内での呼び名 */
  key: "mpl" | "orbital";
  repo: string;
  /** digest.json の radar フィールドがこれと一致しなければ拒否 */
  radar: string;
  label: string;
  url: string;
  site: string;
}

/** 接続先の台帳。ここ以外へは取りに行かない */
export const FRONTIER_SOURCES: readonly FrontierSourceDef[] = Object.freeze([
  {
    key: "mpl",
    repo: "Mathematical-Physics-Lab-",
    radar: "math-physics-radar",
    label: "数学・数理物理",
    url: "https://raw.githubusercontent.com/gentaron/Mathematical-Physics-Lab-/HEAD/docs/radar/digest.json",
    site: "https://github.com/gentaron/Mathematical-Physics-Lab-",
  },
  {
    key: "orbital",
    repo: "orbital-eternity",
    radar: "orbital-deeptech-radar",
    label: "ディープテック",
    url: "https://raw.githubusercontent.com/gentaron/orbital-eternity/HEAD/public/radar/digest.json",
    site: "https://orbieter.netlify.app/",
  },
]);
const ALLOWED_HOST = "raw.githubusercontent.com";

export interface FrontierItem {
  id: string;
  title: string;
  url: string;
  summary: string;
  date: string;
  firstSeenAt: string;
  topics: string[];
  tier: number | null;
  rank: number | null;
  sources: string[];
}

export interface FrontierFeed {
  key: FrontierSourceDef["key"];
  repo: string;
  label: string;
  site: string;
  sourceUrl: string;
  status: "ok" | "stale" | "unavailable" | "invalid";
  generatedAt: string | null;
  ageHours: number | null;
  note: string;
  integrity: "verified" | "unchecked" | "mismatch";
  health: { sources: number; ok: number; failed: number } | null;
  topics: { id: string; label: string; count: number }[];
  items: FrontierItem[];
}

type Fetcher = typeof fetch;

/* ---- 文字列の掃除 ---- */
// 制御文字・双方向制御・ゼロ幅文字。画面の見た目を偽装する文字を残さない
const INVISIBLE = /[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁠-⁤⁦-⁯﻿]/g;
const text = (x: unknown, limit: number): string =>
  typeof x === "string" ? x.replace(INVISIBLE, " ").replace(/\s+/g, " ").trim().slice(0, limit) : "";
const nonNegInt = (x: unknown): number | null =>
  typeof x === "number" && Number.isInteger(x) && x >= 0 ? x : null;
const SLUG = /^[a-z0-9][a-z0-9-]{0,39}$/;
function iso(x: unknown): string | null {
  if (typeof x !== "string") return null;
  const n = Date.parse(x);
  return Number.isFinite(n) ? new Date(n).toISOString() : null;
}
function httpsUrl(raw: unknown): string {
  if (typeof raw !== "string" || raw.length > 600) return "";
  try {
    const u = new URL(raw);
    if (u.protocol !== "https:" || u.username || u.password || u.port) return "";
    return u.toString();
  } catch { return ""; }
}

/**
 * 生成側 (Python: json.dumps(sort_keys=True, separators=(",", ":"), ensure_ascii=False)) と
 * 1 バイト違わず同じ直列化。数値は整数しか入れない約束 (浮動小数は言語で表記が割れる)。
 */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return "[" + value.map(canonicalJson).join(",") + "]";
  if (value && typeof value === "object") {
    const o = value as Record<string, unknown>;
    return "{" + Object.keys(o).sort().map((k) => JSON.stringify(k) + ":" + canonicalJson(o[k])).join(",") + "}";
  }
  if (typeof value === "number" && !Number.isInteger(value)) throw new Error("non-integer in digest");
  return JSON.stringify(value);
}

export async function sha256Hex(s: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function degraded(def: FrontierSourceDef, status: FrontierFeed["status"], note: string,
                  integrity: FrontierFeed["integrity"] = "unchecked"): FrontierFeed {
  return {
    key: def.key, repo: def.repo, label: def.label, site: def.site, sourceUrl: def.url,
    status, generatedAt: null, ageHours: null, note, integrity, health: null, topics: [], items: [],
  };
}

function assertPinned(def: FrontierSourceDef): void {
  const u = new URL(def.url);
  if (u.protocol !== "https:" || u.hostname !== ALLOWED_HOST || u.port || u.search || u.hash ||
      u.username || u.password || !u.pathname.startsWith("/gentaron/" + def.repo + "/HEAD/") ||
      !u.pathname.endsWith("/digest.json")) {
    throw new Error("frontier source not pinned");
  }
}

/** 1 つの digest を取りに行き、検証して返す。失敗しても例外を投げず、状態として返す */
export async function fetchFrontierFeed(
  def: FrontierSourceDef,
  now: number = Date.now(),
  request: Fetcher = fetch
): Promise<FrontierFeed> {
  try { assertPinned(def); } catch { return degraded(def, "invalid", "接続先が台帳と一致しません"); }
  let body: string;
  try {
    const res = await request(def.url, {
      method: "GET",
      redirect: "manual", // Workers は redirect="error" 非対応。3xx は下の ok 判定で落ちる
      headers: { Accept: "application/json, text/plain;q=0.9" },
      signal: AbortSignal.timeout(4500),
    });
    if (!res.ok) return degraded(def, "unavailable", def.repo + " HTTP " + res.status);
    const ctype = res.headers.get("content-type") || "";
    // raw.githubusercontent.com は text/plain で返す。HTML などは拒否
    if (!/^(application\/json|text\/plain)\b/i.test(ctype)) return degraded(def, "invalid", "JSON以外の応答を拒否しました");
    const size = Number(res.headers.get("content-length"));
    if (Number.isFinite(size) && size > MAX_BODY_BYTES) return degraded(def, "invalid", "データが大きすぎます");
    body = await res.text();
    if (body.length > MAX_BODY_BYTES) return degraded(def, "invalid", "データが大きすぎます");
  } catch {
    return degraded(def, "unavailable", "接続失敗・タイムアウト");
  }
  return parseFrontierDigest(def, body, now);
}

/** 本文の検証。ネットワークと切り離してテストできるよう分けてある */
export async function parseFrontierDigest(def: FrontierSourceDef, body: string, now: number): Promise<FrontierFeed> {
  let raw: unknown;
  try { raw = JSON.parse(body); } catch { return degraded(def, "invalid", "不正なJSONです"); }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return degraded(def, "invalid", "不正なJSONです");
  const d = raw as Record<string, unknown>;
  if (d.schema !== FRONTIER_SCHEMA || d.radar !== def.radar || !Array.isArray(d.items)) {
    return degraded(def, "invalid", "形式・提供元が一致しません");
  }
  const generatedAt = iso(d.generated_at);
  const t = generatedAt ? Date.parse(generatedAt) : NaN;
  if (!generatedAt || t > now + 5 * 60_000) return degraded(def, "invalid", "更新時刻が不正です");
  if (d.items.length > MAX_ITEMS) return degraded(def, "invalid", "件数が上限を超えています");

  // 本文の完全性。生成側が付けたハッシュと、受け取った items から計算したハッシュを比べる
  let digest: string;
  try { digest = await sha256Hex(canonicalJson(d.items)); }
  catch { return degraded(def, "invalid", "整数以外の数値を含みます", "mismatch"); }
  if (typeof d.items_sha256 !== "string" || d.items_sha256 !== digest) {
    return degraded(def, "invalid", "本文のハッシュが一致しません (途中で切れたか書き換わった)", "mismatch");
  }

  const items: FrontierItem[] = [];
  for (const entry of d.items) {
    if (!entry || typeof entry !== "object") continue;
    const x = entry as Record<string, unknown>;
    const id = text(x.id, 40), title = text(x.title, 300), url = httpsUrl(x.url);
    const date = iso(x.date), firstSeenAt = iso(x.first_seen) ?? date;
    if (!id || !title || !url || !date || !firstSeenAt) continue;
    // 論文の日付・初出が digest の生成より未来なら、時刻の付け方が壊れている
    if (Date.parse(date) > t + 60_000 || Date.parse(firstSeenAt) > t + 60_000) continue;
    const rankMilli = nonNegInt(x.rank_milli);
    items.push({
      id, title, url,
      summary: text(x.summary, 280),
      date, firstSeenAt,
      topics: Array.isArray(x.topics)
        ? x.topics.filter((v): v is string => typeof v === "string" && SLUG.test(v)).slice(0, 8) : [],
      tier: nonNegInt(x.tier),
      rank: rankMilli === null ? null : rankMilli / 1000,
      sources: Array.isArray(x.source_names)
        ? x.source_names.map((v) => text(v, 60)).filter(Boolean).slice(0, 3) : [],
    });
  }
  const h = d.health && typeof d.health === "object" ? d.health as Record<string, unknown> : null;
  const health = h && nonNegInt(h.sources) !== null && nonNegInt(h.ok) !== null && nonNegInt(h.failed) !== null
    ? { sources: h.sources as number, ok: h.ok as number, failed: h.failed as number } : null;
  const topics = Array.isArray(d.topics) ? d.topics.slice(0, 20).flatMap((v: unknown) => {
    if (!v || typeof v !== "object") return [];
    const o = v as Record<string, unknown>;
    const id = typeof o.id === "string" && SLUG.test(o.id) ? o.id : "";
    const label = text(o.label, 60), count = nonNegInt(o.count);
    return id && label && count !== null ? [{ id, label, count }] : [];
  }) : [];
  const ageMs = Math.max(0, now - t);
  return {
    key: def.key, repo: def.repo, label: def.label, site: def.site, sourceUrl: def.url,
    status: ageMs > FRONTIER_STALE_AFTER_MS ? "stale" : "ok",
    generatedAt,
    ageHours: Math.round(ageMs / 36_000) / 100,
    note: "外部フィードの見出しと要約の写しです。研究の正しさ・市場への影響は判定していません。",
    integrity: "verified",
    health, topics, items,
  };
}

/** 台帳の全データ源を並列に取得。どれかが落ちても他は返す */
export async function fetchFrontier(now: number = Date.now(), request: Fetcher = fetch): Promise<FrontierFeed[]> {
  return Promise.all(FRONTIER_SOURCES.map((def) => fetchFrontierFeed(def, now, request)));
}

export const FRONTIER_BOUNDARIES = Object.freeze({
  researchToMarketFactors: "disabled",
  topicToSectorMapping: "none",
  investmentAdvice: false,
});

export function buildFrontierPayload(feeds: FrontierFeed[], now: number = Date.now()) {
  return {
    schema: "qaiz.frontier/1",
    generatedAt: new Date(now).toISOString(),
    disclaimer: "研究の最前線の見出しを読むための束です。株式スコア・見通し・予測には一切入力していません。",
    feeds,
    boundaries: FRONTIER_BOUNDARIES,
  };
}
