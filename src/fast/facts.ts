/**
 * 古くなる事実を 1 行で返す (qaiz_fast)。サポート終了日と、登録された不具合。
 *
 * AI は学習した時点の知識で答えてしまう。検索すると古い記事が混ざる。だから元の台帳にだけ聞き、1 行に縮める。
 *
 * - 使うのは、商用利用と再配布を許すライセンスが明記された出所だけ (2026-12-30 の所有者の指示)。
 *   endoflife.date は MIT、OSV.dev の npm・PyPI の範囲は CC BY 4.0 と Apache 2.0。
 *   npm と PyPI の登録所は、有料提供の可否が規約に明記されていないので外した。最新版は答えない
 * - 出所ごとに公開面 (/api/fast/eol/ など) を分け、権利台帳で 1 つずつ開け閉めする
 * - 分からないことは書かない。取れなかった・載っていないを「問題なし」と読ませない
 */

import { BLS_NOTE, ECONOMY_ITEM, ECONOMY_PREFIX, parseAsk, stockLine } from "./economy.ts";

export const FAST_PREFIX = "/api/fast/";
export const MAX_ITEMS = 20;
/** 会社 1 社は SEC へ 6 回聞く。ほかの 4 件ぶんと数えて、1 回の呼び出しの取得数を抑える */
export const STOCK_COST = 4;
const TIMEOUT_MS = 2_500;
/** 外の応答の上限 */
const MAX_BYTES = 6_000_000;

export type Kind = "eol" | "osv";
/** エッジに置く秒数 */
export const FAST_TTL: Record<Kind, number> = { eol: 3_600, osv: 3_600 };

const NAME: Record<"npm" | "pypi" | "eol", RegExp> = {
  npm: /^(?:@[a-z0-9~-][a-z0-9._~-]*\/)?[a-z0-9~-][a-z0-9._~-]*$/i,
  pypi: /^[a-z0-9](?:[a-z0-9._-]*[a-z0-9])?$/i,
  eol: /^[a-z0-9][a-z0-9-]*$/,
};
const VERSION = /^[0-9a-z][0-9a-z.+!_-]{0,63}$/i;

export interface Item { kind: "npm" | "pypi" | "eol"; name: string; version: string | null }

/** よく聞かれる呼び名。サポート期限の台帳での名前に直す */
const EOL_ALIAS: Record<string, string> = { node: "nodejs", "node.js": "nodejs", postgres: "postgresql", k8s: "kubernetes", golang: "go", mac: "macos", win: "windows" };

/** "npm:next@15.0.0" "pypi:torch@2.0.0" "eol:nodejs@20"。頭が無いものは推測せずに断る */
export function parseItem(raw: unknown): Item {
  const m = /^(npm|pypi|eol):(.+)$/i.exec(String(raw ?? "").trim());
  if (!m) throw new Error("頭に stock: us: eu: fx: country: npm: pypi: eol: のどれかを付ける (例 stock:AAPL、npm:next@15.0.0)");
  const kind = m[1].toLowerCase() as Item["kind"];
  const at = m[2].lastIndexOf("@");
  let name = at > 0 ? m[2].slice(0, at) : m[2];
  const version = at > 0 ? m[2].slice(at + 1).replace(/^v(?=\d)/, "") : null;
  if (kind === "eol") name = EOL_ALIAS[name.toLowerCase()] ?? name.toLowerCase();
  if (name.length > 214 || !NAME[kind].test(name)) throw new Error("名前の形が違う");
  if (version !== null && !VERSION.test(version)) throw new Error("版の形が違う");
  if (kind !== "eol" && version === null) throw new Error(`版を付ける (例 ${kind}:${name}@1.0.0)。最新版は扱っていない`);
  return { kind, name, version };
}

/* ---------- 版の比較 ---------- */

/** 数字の並びと、試作版かどうか。読めない版は null */
function parts(v: string): { n: number[]; pre: string } | null {
  const m = /^(\d+(?:\.\d+)*)(.*)$/.exec(v.replace(/^v/, ""));
  if (!m) return null;
  const rest = m[2].replace(/\+.*$/, "");
  return { n: m[1].split(".").map(Number), pre: /^\.?post/i.test(rest) ? "" : rest };
}
/** a < b なら負。どちらかが読めなければ null (推測で並べない) */
export function compareVersions(a: string, b: string): number | null {
  const x = parts(a), y = parts(b);
  if (!x || !y) return null;
  for (let i = 0; i < Math.max(x.n.length, y.n.length); i++) {
    const d = (x.n[i] ?? 0) - (y.n[i] ?? 0);
    if (d) return d;
  }
  if (!x.pre || !y.pre) return Number(!x.pre) - Number(!y.pre);
  return x.pre === y.pre ? 0 : null;
}

/* ---------- 取得 (公開面 /api/fast/* の中身) ---------- */

export class NotFound extends Error {}

async function open(url: string, init: RequestInit = {}): Promise<Response> {
  const res = await fetch(url, { ...init, headers: { Accept: "application/json", "User-Agent": "QAIZ (+https://minaeureka.fyi/legal/contact)", ...init.headers }, signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (res.status === 404) throw new NotFound("見つからない");
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  if (Number(res.headers.get("Content-Length")) > MAX_BYTES) throw new Error("応答が大きすぎる");
  return res;
}
const getJson = async (url: string, init?: RequestInit): Promise<any> => (await open(url, init)).json();

const str = (v: unknown, n = 60) => (typeof v === "string" && v.trim() ? v.replace(/[\s|]+/g, " ").trim().slice(0, n) : null);

const ECOSYSTEM: Record<string, string> = { npm: "npm", pypi: "PyPI" };
/** 商用利用と再配布の条件を確かめた記録だけを使う: GitHub・PyPA は CC BY 4.0、OpenSSF の悪意ある版は Apache 2.0 */
const LICENSED = /^(?:GHSA|PYSEC|MAL)-/;
const RANK = ["LOW", "MODERATE", "HIGH", "CRITICAL"];

/** その版に効いている範囲の「直った版」のうち、一番近いもの */
function fixFor(vuln: any, ecosystem: string, name: string, version: string): string | null {
  let best: string | null = null;
  for (const a of vuln.affected ?? []) {
    if (a.package?.ecosystem !== ecosystem || String(a.package?.name).toLowerCase() !== name.toLowerCase()) continue;
    for (const r of a.ranges ?? []) for (const e of r.type === "GIT" ? [] : r.events ?? []) {
      if (typeof e.fixed !== "string") continue;
      const later = compareVersions(e.fixed, version);
      if (later === null || later <= 0) continue;
      if (best === null || (compareVersions(e.fixed, best) ?? 0) < 0) best = e.fixed;
    }
  }
  return best;
}

export async function loadFact(kind: Kind, name: string, version: string | null): Promise<Record<string, unknown>> {
  if (kind === "eol") {
    const v = (await getJson(`https://endoflife.date/api/v1/products/${name}/`)).result;
    return { label: str(v.label), releases: v.releases.map((r: any) => ({ name: str(r.name, 30), lts: r.isLts === true, eol: r.isEol === true, eolFrom: str(r.eolFrom, 10), maintained: r.isMaintained === true, latest: str(r.latest?.name, 30) })) };
  }
  // OSV は "npm/next" の形で受ける
  if (kind !== "osv") throw new NotFound("扱っていない出所");
  const slash = name.indexOf("/");
  const ecosystem = ECOSYSTEM[name.slice(0, slash)], pkg = name.slice(slash + 1);
  if (!ecosystem || !version) throw new NotFound("版が要る");
  const vulns: any[] = [];
  let token: string | undefined, more = false;
  for (let page = 0; page < 3; page++) {
    const v = await getJson("https://api.osv.dev/v1/query", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ package: { name: pkg, ecosystem }, version, ...(token ? { page_token: token } : {}) }) });
    vulns.push(...(v.vulns ?? []));
    token = v.next_page_token;
    more = !!token;
    if (!more) break;
  }
  // 同じ不具合が GHSA と PYSEC の両方で届くので、別名でまとめる。撤回されたものは数えない
  const seen = new Set<string>();
  const live = vulns.filter((v) => !v.withdrawn), usable = live.filter((v) => LICENSED.test(v.id));
  const rows = usable.sort((a, b) => Number(b.id.startsWith("GHSA")) - Number(a.id.startsWith("GHSA"))).filter((v) => {
    const ids = [v.id, ...(v.aliases ?? [])];
    const dup = ids.some((i) => seen.has(i));
    for (const i of ids) seen.add(i);
    return !dup;
  }).map((v) => ({ id: str(v.id, 40), cve: str((v.aliases ?? []).find((a: string) => a.startsWith("CVE-")), 30), severity: RANK.includes(v.database_specific?.severity) ? v.database_specific.severity : null, malicious: v.id.startsWith("MAL-"), fixed: fixFor(v, ecosystem, pkg, version) }));
  return { vulns: rows, more, omitted: live.length - usable.length };
}

/* ---------- 1 行にする ---------- */

const join = (...xs: (string | null | false | undefined)[]) => xs.filter(Boolean).join(" | ");

const SOURCE = "出典 OSV.dev (要約)";
export function vulnLine(item: Item, v: { vulns: any[]; more: boolean; omitted: number }): string {
  const head = `${item.kind}:${item.name}@${item.version}`;
  const list = `https://osv.dev/list?q=${encodeURIComponent(item.name)}&ecosystem=${ECOSYSTEM[item.kind]}`;
  const rest = v.omitted ? `ほかに ${v.omitted} 件 (利用条件を確かめていない記録。中身は出典で)` : null;
  if (!v.vulns.length) return join(head, rest ?? "登録された不具合なし (安全の保証ではない)", list, SOURCE);
  const bad = v.vulns.find((x) => x.malicious);
  if (bad) return join(head, `危険: 悪意のある版として登録 (${bad.id})`, `https://osv.dev/vulnerability/${bad.id}`, SOURCE);
  const worst = [...v.vulns].sort((a, b) => RANK.indexOf(b.severity) - RANK.indexOf(a.severity));
  const fixes = v.vulns.map((x) => x.fixed);
  // 1 件でも直った版が分からなければ「全部直る版」とは言わない
  let all: string | null = v.omitted || v.more ? null : fixes[0];
  for (const f of fixes) { const d: number | null = f && all ? compareVersions(f, all) : null; if (d === null) { all = null; break; } if (d > 0) all = f; }
  return join(head, `不具合 ${v.vulns.length}${v.more ? "+" : ""} 件${worst[0].severity ? `・最高 ${worst[0].severity}` : ""} (${worst.slice(0, 3).map((x) => x.cve ?? x.id).join("、")})${all ? `・全部直る版 ${all}` : "・直った版が不明なものあり"}`,
    rest, `https://osv.dev/vulnerability/${worst[0].id}`, SOURCE);
}

export function eolLine(item: Item, fact: Record<string, any>): string {
  const page = `https://endoflife.date/${item.name}`;
  const one = (r: any) => `${r.name}${r.lts ? " LTS" : ""} ${r.eol ? "終了" : "終了予定"} ${r.eolFrom ?? "日付なし"}${r.latest ? ` 最新 ${r.latest}` : ""}`;
  if (item.version) {
    // 20.11.1 と書かれたら、20.11 → 20 の順に当てはまる系列を探す
    for (let v = item.version; v; v = v.includes(".") ? v.slice(0, v.lastIndexOf(".")) : "") {
      const r = fact.releases.find((x: any) => x.name === v);
      if (r) return join(`eol:${item.name} ${one(r)}`, r.maintained ? "サポート中" : "サポート切れ", page);
    }
    return join(`eol:${item.name} ${item.version} の系列は載っていない`, page);
  }
  const live = fact.releases.filter((r: any) => r.maintained);
  const past = fact.releases.find((r: any) => !r.maintained);
  return join(`eol:${item.name} サポート中: ${live.slice(0, 6).map(one).join("、") || "なし"}${live.length > 6 ? ` ほか ${live.length - 6}` : ""}`, past && `直近の終了: ${past.name} (${past.eolFrom ?? "日付なし"})`, page);
}

/** 道具の本体。get は公開面を通るので、台帳が止めている出所はここで断られる */
export async function fast(items: unknown, get: (path: string) => Promise<Response>): Promise<string> {
  const list = Array.isArray(items) ? items : typeof items === "string" ? items.split(/[\s,]+/).filter(Boolean) : [];
  if (!list.length) throw new Error("items が空です (例 [\"npm:next@15.0.0\", \"eol:nodejs\"])");
  if (list.length > MAX_ITEMS) throw new Error(`一度に ${MAX_ITEMS} 件まで`);
  const stocks = list.filter((x) => /^stock:/i.test(String(x).trim())).length;
  if (list.length + stocks * (STOCK_COST - 1) > MAX_ITEMS) throw new Error(`stock: は 1 件を ${STOCK_COST} 件と数える。会社は一度に ${MAX_ITEMS / STOCK_COST} 社まで`);
  const read = async (path: string) => {
    const res = await get(path);
    if (res.ok) return res.json() as Promise<any>;
    if (res.status === 451) throw new Error("停止中 (権利台帳で許諾待ち)");
    throw new Error(res.status === 404 ? "見つからない" : "取得できない");
  };
  const load = (path: string) => read(FAST_PREFIX + path);
  // 同じ統計を何件聞かれても、読むのは 1 回
  const parts = new Map<string, Promise<any>>();
  const why = (e: unknown) => (e as Error).message;
  const lines = await Promise.all(list.map(async (raw) => {
    try {
      const text = String(raw).trim();
      if (ECONOMY_ITEM.test(text)) {
        const ask = parseAsk(text);
        if (ask.kind === "stock") return stockLine(await load(`stock/${ask.id}`));
        if (!parts.has(ask.part)) parts.set(ask.part, read(ECONOMY_PREFIX + ask.part));
        const got = await parts.get(ask.part);
        return `${ask.line(got.data)} | 取得 ${got.retrievedAt.slice(0, 10)}`;
      }
      const item = parseItem(raw);
      const id = encodeURIComponent(item.name);
      if (item.kind === "eol") return eolLine(item, await load(`eol/${id}`));
      return vulnLine(item, await load(`osv/${item.kind}/${id}?version=${encodeURIComponent(item.version!)}`));
    } catch (e) { return `${String(raw).replace(/[\s<>]+/g, " ").slice(0, 80)}: ${why(e)}`; }
  }));
  if (parts.has("us-labor")) lines.push(BLS_NOTE);
  return lines.join("\n");
}
