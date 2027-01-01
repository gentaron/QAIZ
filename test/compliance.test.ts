import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import {
  OWN_SURFACES, REGISTRY, SURFACES, collectableHosts, collectorAllowed, decide, featureCleared, findSurface, compliancePayload,
  sourceAllows, sourceCleared, useRegistryForTesting,
} from "../src/compliance/rights.ts";
import type { RightsRegistry, SourceRights } from "../src/compliance/rights.ts";
import { EgressBlockedError, guardFetch } from "../src/compliance/egress.ts";
import { RSS_FEEDS } from "../src/config/index.ts";
import { SOCIAL_FEEDS } from "../src/datasources/social.ts";
import { FRONTIER_SOURCES } from "../src/frontier.ts";
import { clearedRegistry } from "./helpers.ts";
import type { Env } from "../src/types.ts";

const root = join(import.meta.dirname, "..");
const read = (p: string) => readFileSync(join(root, p), "utf8");
const clone = (r: RightsRegistry) => JSON.parse(JSON.stringify(r)) as RightsRegistry;

/** env に触れたら落ちる。止めた公開面は保存領域にも Workers AI にも触れずに答える */
function untouchableEnv(): Env {
  return new Proxy({}, {
    get(_t, k) {
      if (k === "UNDERCURRENT_INTELLIGENCE_URL") return "https://seoaiweb.netlify.app/api/intelligence";
      throw new Error(`env.${String(k)} に触れた`);
    },
  }) as Env;
}
const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;

async function worker() {
  return (await import("../src/index.ts")).default;
}

/** 外向きの fetch を数える偽物を入れ、関門を入れ直す (関門は差し替え時点の fetch を包む) */
function spyFetch(t: { after: (fn: () => void) => void }) {
  const real = globalThis.fetch;
  const calls: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    calls.push(String(input instanceof Request ? input.url : input));
    return new Response("{}", { status: 200 });
  }) as typeof fetch;
  t.after(() => { globalThis.fetch = real; });
  return calls;
}

/** 所有者が許諾した出所 (2026-12-29、MCP の 2 つは 2026-12-30、株と経済の 5 つは 2027-01-01)。増やすときは、証拠と一緒にここも直す */
const MCP_CLEARED = ["bls-public-data", "ecb-reference-rates", "endoflife-date", "frb-h15", "osv-dev", "sec-edgar", "worldbank-wdi"];
const FAST_OPEN = ["/api/economy/companies", "/api/economy/euro", "/api/economy/us-labor", "/api/economy/us-rates", "/api/economy/world", "/api/fast/eol/", "/api/fast/osv/", "/api/fast/stock/"];
const CLEARED = [
  "bls-public-data",
  "ecb-reference-rates",
  "endoflife-date",
  "frb-h15",
  "noaa-coops",
  "noaa-ghcn-daily",
  "noaa-gml",
  "noaa-ndbc",
  "noaa-nws",
  "noaa-swpc",
  "openfda",
  "osv-dev",
  "sec-edgar",
  "usgs-earthquakes",
  "usgs-volcano",
  "usgs-water",
  "worldbank-wdi",
];

/* ---------------- 台帳そのもの ---------------- */

test("台帳: cleared と書いても、確認者・確認日・証拠が欠ければ許諾済みにならない (わざと壊した入力)", () => {
  const base = REGISTRY.sources[0];
  const forged: SourceRights = { ...base, licenseStatus: "cleared", automatedAccess: "allowed", commercialUse: "allowed", redistribution: "allowed", mcpDistribution: "allowed" };
  assert.equal(sourceCleared(forged), false, "確認の記録なし");
  assert.equal(sourceCleared({ ...forged, reviewer: "owner", reviewedAt: "2026-12-03", evidence: [] }), false, "証拠なし");
  assert.equal(sourceCleared({ ...forged, reviewer: "owner", reviewedAt: "昨日", evidence: ["x"] }), false, "日付の形が違う");
  assert.equal(sourceCleared({ ...forged, reviewer: " ", reviewedAt: "2026-12-03", evidence: ["x"] }), false, "確認者が空白");
  assert.equal(sourceCleared({ ...forged, reviewer: "owner", reviewedAt: "2026-12-03", evidence: ["https://example.com/terms 2026-12-03 確認"] }), true);
});

test("台帳: 用途ごとに許可が要る (取得してよくても、再配布・商用・MCP が未確認なら公開しない)", () => {
  const ok = { reviewer: "owner", reviewedAt: "2026-12-03", evidence: ["契約書 #1"] };
  const s: SourceRights = { ...REGISTRY.sources[0], ...ok, licenseStatus: "cleared", automatedAccess: "allowed" };
  assert.equal(sourceAllows(s, "collect"), true);
  assert.equal(sourceAllows(s, "publish"), false, "redistribution / commercialUse が unknown");
  const pub = { ...s, redistribution: "allowed" as const, commercialUse: "allowed" as const };
  assert.equal(sourceAllows(pub, "publish"), true);
  assert.equal(sourceAllows(pub, "mcp"), false, "MCP 配布は別に許可が要る");
  assert.equal(sourceAllows({ ...pub, automatedAccess: "unknown" }, "collect"), false, "自動取得が未確認なら取得しない");
});

test("台帳: 出荷時の状態は「確認なしで許諾済み」が 1 件も無い。advisory と AI 生成文も止まっている", () => {
  for (const s of REGISTRY.sources) {
    if (s.licenseStatus === "cleared") assert.ok(sourceCleared(s), `${s.id} は cleared なのに確認の記録が無い`);
    assert.ok(s.hosts.length > 0 && s.notes.length > 0, s.id);
  }
  assert.equal(REGISTRY.policy, "deny-by-default");
  // 所有者が許諾を登録したら、この 3 行は更新してよい (それ以外の検査は残す)
  assert.deepEqual(REGISTRY.sources.filter(sourceCleared).map((s) => s.id).sort(), CLEARED);
  assert.deepEqual(REGISTRY.sources.filter((s) => sourceAllows(s, "mcp")).map((s) => s.id).sort(), MCP_CLEARED);
  assert.deepEqual(SURFACES.filter((s) => s.sources.length && decide(s.path).allowed).map((s) => s.path).sort(), FAST_OPEN);
  assert.equal(collectorAllowed("physical"), false, "Worker の収集は動き出さない");
  assert.equal(REGISTRY.features.advisory.status, "blocked");
  assert.equal(REGISTRY.features["ai-generated-text"].status, "blocked");
});

test("販売: 許諾も課金の入口も無い。支払いのパスは台帳に載っていないので 451 で止まる", () => {
  assert.equal(featureCleared(REGISTRY, "commerce:methodology"), false);
  for (const path of ["/api/x402", "/api/x402/catalog", "/api/pay", "/api/checkout"]) {
    assert.equal(decide(path).allowed, false, path);
    assert.equal(decide(path, "mcp").allowed, false, path);
  }
  // cleared と書くだけでは開かない。確認者・確認日・証拠が要る
  const reg = structuredClone(REGISTRY);
  reg.features["commerce:methodology"].status = "cleared";
  assert.equal(featureCleared(reg, "commerce:methodology"), false);
});

test("台帳: コードが取りに行く外部ホストは、全部台帳に載っている (載っていなければ関門が止めるが、台帳から消えた出所を作らない)", () => {
  const registered = new Set(REGISTRY.sources.flatMap((s) => s.hosts));
  const toml = read("wrangler.toml");
  const hosts = [
    ...RSS_FEEDS.map((f) => f.url),
    ...SOCIAL_FEEDS.map((s) => s.url),
    ...FRONTIER_SOURCES.map((f) => f.url),
    /UNDERCURRENT_INTELLIGENCE_URL = "([^"]+)"/.exec(toml)![1],
    // src に直書きされた取得先 (説明用の URL ではなく、実際に要求を出すもの)
    ...[...read("src/datasources/yahoo.ts").matchAll(/"(https:\/\/[^"/]+)/g)].map((m) => m[1]),
    ...[...read("src/datasources/stooq.ts").matchAll(/`(https:\/\/[^`/]+)/g)].map((m) => m[1]),
    ...[...read("src/physical/sources.ts").matchAll(/["`](https:\/\/[^"`/]+)/g)].map((m) => m[1]),
    ...[...read("src/physical/fluctuations.ts").matchAll(/url: "(https:\/\/[^"/]+)/g)].map((m) => m[1]),
    ...[...read("src/fx/desk.ts").matchAll(/"(https:\/\/[^"/]+)/g)].map((m) => m[1]),
  ].map((u) => new URL(u).hostname);
  assert.ok(hosts.length >= 20);
  const missing = [...new Set(hosts)].filter((h) => !registered.has(h));
  assert.deepEqual(missing, [], "configs/data_rights.json に出所を登録する (licenseStatus は unverified か blocked で)");
});

test("台帳: index.ts のすべての /api/* ルートに、公開面の対応がある (無いものは常に 451 になるが、台帳で見えなくなる)", () => {
  const src = read("src/index.ts");
  const paths = new Set<string>();
  for (const m of src.matchAll(/path === "(\/api\/[^"]+)"/g)) paths.add(m[1]);
  for (const m of src.matchAll(/path\.startsWith\("(\/api\/[^"]+)"\)/g)) paths.add(m[1]);
  const exempt = new Set(["/api/refresh", "/api/physical/refresh"]); // 収集の関門で別に判定する
  const unmapped = [...paths].filter((p) => !exempt.has(p) && !findSurface(p));
  assert.ok(paths.size >= 30);
  assert.deepEqual(unmapped, []);
});

test("台帳: 本番のコードはテスト用の差し替え口を呼ばない", () => {
  const walk = (dir: string): string[] => readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? walk(p) : p.endsWith(".ts") ? [p] : [];
  });
  for (const f of walk(join(root, "src"))) {
    if (f.endsWith(join("compliance", "rights.ts"))) continue;
    assert.doesNotMatch(readFileSync(f, "utf8"), /useRegistryForTesting/, f);
  }
});

/* ---------------- 公開の関門 ---------------- */

test("公開: 出荷時の台帳では、自前の公開面と許諾済みの即答だけが開いていて、それ以外は全部止まっている", () => {
  const open = SURFACES.filter((s) => decide(s.path).allowed).map((s) => s.path);
  assert.deepEqual(open.sort(), [...OWN_SURFACES.map((s) => s.path), ...FAST_OPEN].sort());
  assert.ok(OWN_SURFACES.every((s) => s.sources.length === 0), "自前の公開面は外部の出所に依存しない");
  assert.equal(decide("/api/does-not-exist").allowed, false, "台帳に無いパスは止める");
  assert.equal(decide("/api/symbol/7203.T").allowed, false);
});

test("公開: データを許諾しても、投資判断に近い表示と AI 生成文は別の確認が済むまで止まる", () => {
  const reg = clearedRegistry();
  reg.features.advisory.status = "blocked";
  reg.features["ai-generated-text"].status = "blocked";
  assert.equal(decide("/api/sectors", "publish", reg).allowed, true);
  for (const p of ["/api/outlook", "/api/screener", "/api/factors", "/api/forecasts", "/api/feed", "/api/overview", "/api/presets", "/api/expectations"]) {
    const d = decide(p, "publish", reg);
    assert.equal(d.allowed, false, p);
    assert.ok(d.reasons.some((r) => r.includes("advisory")), p);
  }
  assert.ok(decide("/api/news", "publish", reg).reasons.some((r) => r.includes("AI")));
  // 1 つの出所だけ未確認に戻すと、それに依存する公開面だけが止まる
  const one = clearedRegistry();
  one.sources.find((s) => s.id === "reddit")!.licenseStatus = "unverified";
  assert.equal(decide("/api/social", "publish", one).allowed, false);
  assert.deepEqual(decide("/api/social", "publish", one).missing, ["reddit"]);
  assert.equal(decide("/api/sectors", "publish", one).allowed, true);
});

test("公開: 止めた /api/* は 451 で理由を返し、保存領域・AI・外部に一切触れない (Worker 経由)", async (t) => {
  const calls = spyFetch(t);
  const w = await worker();
  const closed = SURFACES.filter((s) => !decide(s.path).allowed).map((s) => s.path.endsWith("/") ? s.path + "X" : s.path);
  closed.push("/api/does-not-exist", "/api/meta");
  for (const p of closed) {
    const res = await w.fetch(new Request(`https://qaiz.test${p}`), untouchableEnv(), ctx);
    assert.equal(res.status, 451, p);
    const body = await res.json() as { reasons: string[]; registry: string };
    assert.ok(body.reasons.length > 0 && body.registry === "/api/compliance", p);
    assert.equal(res.headers.get("Cache-Control"), "no-store", p);
  }
  // 手動更新は認証より前に止める (トークンが正しくても収集しない)
  for (const p of ["/api/refresh", "/api/physical/refresh"]) {
    const res = await w.fetch(new Request(`https://qaiz.test${p}`, { method: "POST", headers: { Authorization: "Bearer x".repeat(3) } }), untouchableEnv(), ctx);
    assert.equal(res.status, 451, p);
  }
  assert.deepEqual(calls, [], "外部への要求が 1 本も出ていない");
});

test("公開: 自前の公開面 (暦・予定・稼働確認・台帳) は 200 で答え、外部に触れない", async (t) => {
  const calls = spyFetch(t);
  const w = await worker();
  const env = { UNDERCURRENT_INTELLIGENCE_URL: "", AI: { run: async () => { throw new Error("no"); } } } as unknown as Env;
  for (const p of OWN_SURFACES.map((surface) => surface.path).filter((path) => path !== "/api/observations")) {
    const res = await w.fetch(new Request(`https://qaiz.test${p}`), env, ctx);
    assert.equal(res.status, 200, p);
  }
  const c = await (await w.fetch(new Request("https://qaiz.test/api/compliance"), env, ctx)).json() as {
    summary: { cleared: number; surfacesOpen: string[] }; sources: { id: string; effective: { collect: boolean } }[];
  };
  assert.equal(c.summary.cleared, CLEARED.length);
  assert.deepEqual(c.sources.filter((s) => s.effective.collect).map((s) => s.id).sort(), CLEARED);
  assert.deepEqual(calls, []);
});

/* ---------------- 取得の関門 ---------------- */

test("取得: 関門は許諾されていないホストへの要求をネットワークに出す前に止める (わざと Yahoo を呼ぶ)", async () => {
  const seen: string[] = [];
  const inner = (async (u: RequestInfo | URL) => { seen.push(String(u)); return new Response("ok"); }) as typeof fetch;
  const guarded = guardFetch(inner, REGISTRY);
  await assert.rejects(guarded("https://query1.finance.yahoo.com/v8/finance/chart/AAPL"), EgressBlockedError);
  await assert.rejects(guarded(new Request("https://www.reddit.com/r/stocks/.rss")), EgressBlockedError);
  await assert.rejects(guarded("https://evil.example/"), EgressBlockedError, "台帳に無いホストも止める");
  await assert.rejects(guarded("not a url"), EgressBlockedError);
  assert.deepEqual(seen, []);
  assert.deepEqual([...collectableHosts(REGISTRY)].sort(), REGISTRY.sources.filter((s) => CLEARED.includes(s.id)).flatMap((s) => s.hosts).sort());
  // 許諾すれば通る (ホスト単位)
  const reg = clone(REGISTRY);
  const y = reg.sources.find((s) => s.id === "stooq")!;
  Object.assign(y, { licenseStatus: "cleared", automatedAccess: "allowed", reviewer: "owner", reviewedAt: "2026-12-03", evidence: ["書面 #1"] });
  const g2 = guardFetch(inner, reg);
  assert.equal(await (await g2("https://stooq.com/q/d/l/?s=aapl.us&i=d")).text(), "ok");
  await assert.rejects(g2("https://query1.finance.yahoo.com/"), EgressBlockedError);
});

test("取得: Worker の入口を通ると globalThis.fetch に関門が付き、取得コードの生の fetch も止まる", async (t) => {
  const calls = spyFetch(t);
  const w = await worker();
  await w.fetch(new Request("https://qaiz.test/api/health"), { UNDERCURRENT_INTELLIGENCE_URL: "" } as unknown as Env, ctx);
  await assert.rejects(fetch("https://seoaiweb.netlify.app/api/intelligence"), EgressBlockedError);
  const { fetchFrontier } = await import("../src/frontier.ts");
  const feeds = await fetchFrontier();
  assert.ok(feeds.every((f) => f.status !== "ok"), "フロンティアの取得も止まっている");
  assert.deepEqual(calls, []);
});

test("取得: cron は、出所の許諾が無い仕事を 1 つも起動しない (保存領域にも触れない)", async (t) => {
  const calls = spyFetch(t);
  const w = await worker();
  const { PHYSICAL_CRON } = await import("../src/crons.ts");
  const waited: Promise<unknown>[] = [];
  const closed = structuredClone(REGISTRY);
  for (const k of Object.keys(closed.features)) if (k.startsWith("public-curation:/api/economy/")) closed.features[k].status = "unverified";
  useRegistryForTesting(closed);
  t.after(() => useRegistryForTesting(null));
  const c2 = { waitUntil(p: Promise<unknown>) { waited.push(p); }, passThroughOnException() {} } as unknown as ExecutionContext;
  for (const cron of ["*/15 * * * *", PHYSICAL_CRON]) {
    await w.scheduled({ cron, scheduledTime: Date.now(), noRetry() {} } as unknown as ScheduledController, untouchableEnv(), c2);
  }
  assert.equal(waited.length, 0);
  assert.deepEqual(calls, []);
  assert.equal(collectorAllowed("pipeline"), false);
  assert.equal(collectorAllowed("physical"), false);
});

/* ---------------- MCP ---------------- */

async function mcp(method: string, params: Record<string, unknown> = {}) {
  const w = await worker();
  const res = await w.fetch(new Request("https://qaiz.test/api/mcp", {
    method: "POST", headers: { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.7", Authorization: `Bearer ${"o".repeat(32)}` },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  }), { UNDERCURRENT_INTELLIGENCE_URL: "", MCP_OWNER_KEY: "o".repeat(32) } as unknown as Env, ctx);
  return (await res.json() as { result: any }).result;
}

test("MCP: 道具一覧には止まっていない道具しか出ず、止まった公開面は qaiz_api 経由でも読めない", async (t) => {
  const calls = spyFetch(t);
  const names = ((await mcp("tools/list")).tools as { name: string }[]).map((x) => x.name).sort();
  assert.deepEqual(names, ["fetch", "qaiz_1q_questions", "qaiz_1q_today", "qaiz_almanac", "qaiz_api", "qaiz_calendar", "qaiz_deep", "qaiz_fast", "qaiz_metrics", "qaiz_observations", "qaiz_question", "qaiz_rights", "qaiz_risk", "qaiz_snapshot", "qaiz_sources", "search"]);
  for (const name of ["qaiz_overview", "qaiz_screener", "qaiz_symbol", "qaiz_outlook"]) {
    const r = await mcp("tools/call", { name, arguments: { symbol: "AAPL" } });
    assert.equal(r.isError, true, name);
    assert.match(r.content[0].text, /停止中/);
  }
  const viaApi = await mcp("tools/call", { name: "qaiz_api", arguments: { path: "/api/overview" } });
  assert.equal(viaApi.isError, true);
  assert.match(viaApi.content[0].text, /HTTP 451/);
  const viaFetch = await mcp("tools/call", { name: "fetch", arguments: { id: "symbol:AAPL" } });
  assert.equal(viaFetch.isError, true);
  const snap = (await mcp("tools/call", { name: "qaiz_snapshot", arguments: { max_chars: 200000 } })).content[0].text as string;
  assert.match(snap, /停止中/);
  assert.doesNotMatch(snap, /==== 概況|==== SNS|==== 統合観測/, "止めたデータセットの本文を出さない");
  assert.match(snap, /==== 暦 \(\/api\/almanac\)/);
  const search = JSON.parse(((await mcp("tools/call", { name: "search", arguments: { query: "" } })).content[0].text as string)
    .replace(/^<untrusted-data[^\n]*\n[^\n]*\n/, "").replace(/\n<\/untrusted-data>$/, ""));
  assert.ok(search.results.every((r: { id: string }) => r.id.startsWith("api:")), "銘柄を検索しない");
  assert.ok(search.results.every((r: { id: string }) => decide(r.id.slice(4), "mcp").allowed));
  assert.deepEqual(calls, []);
});

test("MCP: 公開 (publish) を許可しても、MCP 配布を許可していなければ MCP からは出ない", () => {
  const reg = clearedRegistry();
  for (const s of reg.sources) s.mcpDistribution = "unknown";
  assert.equal(decide("/api/sectors", "publish", reg).allowed, true);
  assert.equal(decide("/api/sectors", "mcp", reg).allowed, false);
});

test("MCP: 台帳の差し替えは許諾済みの状態でしか道具を戻さない (テスト用の台帳で全部戻る)", async (t) => {
  spyFetch(t);
  useRegistryForTesting(clearedRegistry());
  t.after(() => useRegistryForTesting(null));
  const names = ((await mcp("tools/list")).tools as { name: string }[]).map((x) => x.name);
  assert.ok(names.includes("qaiz_screener") && names.includes("qaiz_overview"));
});

/* ---------------- 静的ページ ---------------- */

const embeddedCharts = new Set([
    "https://ourworldindata.org/grapher/annual-gdp-growth?tab=chart",
    "https://ourworldindata.org/grapher/trade-as-share-of-gdp?tab=chart",
]);

test("静的: ホームの市場チャートはサンドボックス付きで、1Q へのリンクを表示しない", () => {
  const html = read("public/index.html");
  const chart = html.slice(html.indexOf('id="reference-history"'), html.indexOf('aria-labelledby="timeline-heading"'));
  const frames = chart.match(/<iframe\b[^>]*>/g) ?? [];
  assert.deepEqual(frames.map((frame) => frame.match(/\bsrc="([^"]+)"/)?.[1]), [...embeddedCharts]);
  for (const frame of frames) {
    for (const attr of ['sandbox="allow-scripts allow-same-origin"', 'loading="lazy"', 'referrerpolicy="no-referrer"']) {
      assert.ok(frame.includes(attr), attr);
    }
    assert.match(frame, /\btitle="[^"]+"/);
  }
  const frameDirective = read("public/_headers").match(/\bframe-src ([^;]+);/)?.[1];
  assert.equal(frameDirective, [...embeddedCharts].map((url) => new URL(url).origin + new URL(url).pathname).join(" "));
  assert.doesNotMatch(html, /<a\b[^>]*\bhref="[^"]*(onequest1on|#one-question|\/api\/1q\/)/i);
});

test("静的: public/ は自前のページだけ。旧ダッシュボードと研究 JSON を除外し、外部リンクとゲート付き API を限定する", () => {
  const walk = (dir: string): string[] => readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
  const files = walk(join(root, "public")).map((p) => p.slice(join(root, "public").length + 1));
  for (const f of files) {
    assert.ok(!f.startsWith("research/"), `研究 JSON (許諾未確認のデータ由来) を配信しない: ${f}`);
    assert.ok(!/^(fx|worldfield|unified|about)\./.test(f), `旧ページを配信しない: ${f}`);
  }
  for (const f of files.filter((n) => /\.(html|m?js)$/.test(n))) {
    const text = readFileSync(join(root, "public", f), "utf8");
    const verifiedLinks = new Set([
      "https://github.com/gentaron/seo/issues",
      "https://note.com/gensnotes",
      // つなぎ方の行き先 (AI 側の設定画面)
      "https://claude.ai/customize/connectors",
      "https://chatgpt.com/plugins",
      "https://gemini.google.com/customize/connectors",
      "https://grok.com/connectors",
      "https://chat.mistral.ai/",
      "https://www.perplexity.ai/",
      "https://manus.im/",
      "https://www.genspark.ai/",
      "https://copilotstudio.microsoft.com/",
      // 購入画面から財布アプリを開く公式のリンク (行き先は test/fast-pass.test.ts が固定)
      "https://link.metamask.io/dapp/minaeureka.fyi/pass",
      "https://go.cb-w.com/dapp?cb_url=https%3A%2F%2Fminaeureka.fyi%2Fpass",
      "https://metamask.io/download/",
      "https://seoaiweb.netlify.app/",
      "https://www.nasdaq.com/market-activity",
      "https://www.jpx.co.jp/english/markets/indices/index.html",
      "https://www.londonstockexchange.com/en/indices/ftse-100",
      "https://www.hkex.com.hk/Market-Data/Securities-Prices/Equities?sc_lang=en",
      "https://live.euronext.com/en/products/equities/list",
      "https://www.nseindia.in/market-data/live-equity-market",
      "https://www.ecb.europa.eu/stats/policy_and_exchange_rates/euro_reference_exchange_rates/html/index.en.html",
    ]);
    if (f === "index.html") {
      for (const url of [
        "https://www.worldbank.org/en/brief/2025/05/04/inflation-database",
        "https://thedocs.worldbank.org/en/doc/1ad246272dbbc437c74323719506aa0c-0350012021/original/Inflation-data.xlsx",
        "https://data.bis.org/topics/CPI",
        "https://data.bis.org/static/bulk/WS_LONG_CPI_csv_col.zip",
        "https://data.bis.org/help/legal",
        "https://ec.europa.eu/eurostat/api/dissemination/sdmx/2.1/data/prc_hicp_minr/M.I25.TOTAL+CP01+CP02+CP03+CP04+CP05+CP06+CP07+CP08+CP09+CP10+CP11+CP12+CP13.EA21?format=TSV&amp;compressed=false&amp;startPeriod=2021-01",
        "https://ec.europa.eu/eurostat/databrowser/product/view/prc_hicp_minr",
        "https://ec.europa.eu/eurostat/help/copyright-notice",
        "https://ourworldindata.org/grapher/annual-gdp-growth",
        "https://ourworldindata.org/grapher/trade-as-share-of-gdp",
        "https://www.ecb.europa.eu/stats/policy_and_exchange_rates/euro_reference_exchange_rates/html/eurofxref-graph-jpy.en.html",
        "https://www.ecb.europa.eu/stats/policy_and_exchange_rates/euro_reference_exchange_rates/html/eurofxref-graph-usd.en.html",
        "https://www.eia.gov/dnav/pet/hist/LeafHandler.ashx?n=PET&amp;s=WCESTUS1&amp;f=W",
      ]) verifiedLinks.add(url);
    }
    // 市場の数字に添える、発表元へのリンク (台帳の出所と同じ機関だけ)
    const issuers = ["https://www.federalreserve.gov/releases/h15/", "https://www.bls.gov/cpi/", "https://www.bls.gov/ces/", "https://www.sec.gov/edgar/search/", "https://data.worldbank.org/",
      "https://www.ecb.europa.eu/stats/policy_and_exchange_rates/euro_reference_exchange_rates/html/index.en.html"];
    const source = f === "site.js" ? issuers.reduce((t, url) => t.replaceAll(`safeLink("${url}"`, "safeLink("), text) : text;
    const withoutAnchors = source.replace(/<a\b[^>]*?\bhref="(https:\/\/[^"]+)"[^>]*>([\s\S]*?)<\/a>/gi,
      (anchor, url, caption) => verifiedLinks.has(url) ? (caption === url ? "" : caption) : anchor);
    for (const m of withoutAnchors.matchAll(/\/api\/[a-z0-9/._-]+/g)) {
      const p = m[0].replace(/[?.]$/, "");
      const checkedInUi = f === "site.js" && ["/api/reference-rates", "/api/reference-rates/history"].includes(p) &&
        text.includes('if (report?.open !== true)');
      assert.ok(decide(p).allowed || p === "/api/mcp" || (f === "pass.js" && p === "/api/pass" && text.includes("open = r.status === 402")) || checkedInUi, `${f} が止めた公開面を参照している: ${p}`);
    }
    const withoutFrames = f === "index.html"
      ? withoutAnchors.replace(/<iframe\b[^>]*\bsrc="(https:\/\/[^"]+)"[^>]*><\/iframe>/gi,
        (frame, url) => embeddedCharts.has(url) ? "" : frame)
      : withoutAnchors;
    // 共有カードの og:url / og:image は絶対 URL が要る。自分のサイトを指す meta だけを除いて検査する
    // 問いに添える出典。所有者が許諾を確認した発表元 (台帳の frb-h15・worldbank-wdi・ecb-reference-rates) だけ
    const withoutFacts = f === "question.mjs" ? withoutFrames.replace(/https:\/\/(?:data\.worldbank\.org|www\.federalreserve\.gov|www\.ecb\.europa\.eu)\//g, "") : withoutFrames;
    const withoutOwnCards = withoutFacts.replace("http://www.w3.org/2000/svg", "").replace(/<link rel="alternate" hreflang="[a-z]{2}" href="https:\/\/minaeureka\.fyi\/[a-z/]*">/g, "").replace(/<meta property="og:(?:url|image)" content="https:\/\/minaeureka\.fyi\/[a-z0-9./-]*">/g, "");
    assert.doesNotMatch(withoutOwnCards, /https?:\/\/[a-z0-9.-]+\.[a-z]{2,}/i, `${f} に審査対象外の外部 URL がある`);
  }
  for (const f of ["index.html", "legal/terms.html", "legal/privacy.html", "legal/disclaimer.html", "legal/contact.html", "rights.html"]) {
    assert.ok(files.includes(f), f);
  }
  const disclaimer = read("public/legal/disclaimer.html");
  for (const word of ["投資助言ではありません", "利益相反", "AI", "金融商品取引法", "CMSA"]) assert.ok(disclaimer.includes(word), word);
  const privacy = read("public/legal/privacy.html");
  for (const word of ["Cloudflare", "IP アドレス", "GDPR", "PDPA", "個人情報保護法"]) assert.ok(privacy.includes(word), word);
});

test("静的: ページの文言は「勝てる」「儲かる」「有望」「おすすめ銘柄」を使わない", () => {
  const walk = (dir: string): string[] => readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? walk(p) : p.endsWith(".html") ? [p] : [];
  });
  for (const f of walk(join(root, "public"))) {
    // 「…」で括って否定している箇所 (「勝てる」とは書きません) は除いて調べる
    const text = readFileSync(f, "utf8").replace(/「[^」]*」/g, "");
    assert.doesNotMatch(text, /勝てる|儲かる|有望|おすすめ銘柄|必ず上がる/, f);
  }
});

test("public boundary: reject redirects and insecure URLs before following", async () => {
  let calls = 0;
  const inner = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    calls++;
    assert.equal(init?.redirect, "manual");
    return new Response(null, { status: 302, headers: { Location: "https://unlisted.invalid/" } });
  }) as typeof fetch;
  const g = guardFetch(inner, clearedRegistry());
  await assert.rejects(g("https://stooq.com/"), EgressBlockedError);
  await assert.rejects(g("http://stooq.com/"), EgressBlockedError);
  assert.equal(calls, 1);
});
test("public boundary: internal reviewer, evidence, notes and logs do not enter public registry", () => {
  assert.doesNotMatch(JSON.stringify(compliancePayload(clearedRegistry())), /"(reviewer|evidence|notes|recentlyBlockedEgress)"\s*:/);
});

test("philosophy: eight principles, static content", () => {
 const html = read("public/philosophy.html").replace(/<script src="\/intro\.js\?v=[0-9a-f]+"><\/script>\n/, ""); // 全ページ共通の幕開きだけは除く
 assert.equal((html.match(/class="principle card"/g) || []).length, 8);
 for (const title of ["自然に生きる","執着しない","隣人を愛する","自分で考え、価値ある問いを立てる","現実を直視する","行動し、価値を創造する","生命と時間を大切にする","自分自身を絶対視しない"]) assert.ok(html.includes(title), title);
 assert.ok(html.includes("生命と時間の有限性"));
 assert.ok(html.includes("人生は解き尽くすべき問題ではない。生きるものでもあるのだから。"));
 assert.doesNotMatch(html, /\/api\/|<iframe\b|<script\b/i);
});

test("curation-only: source and legacy feature clearance alone cannot reopen public or MCP surfaces", () => {
  const reg = clearedRegistry();
  for (const key of Object.keys(reg.features)) if (key.startsWith("public-curation:")) delete reg.features[key];
  for (const surface of SURFACES.filter(s => s.sources.length)) {
    assert.equal(decide(surface.path, "publish", reg).allowed, false, surface.path);
    assert.equal(decide(surface.path, "mcp", reg).allowed, false, surface.path);
  }
  for (const surface of OWN_SURFACES) assert.equal(decide(surface.path, "publish", reg).allowed, true);
});

test("見た目: 画面に固定する指定は、幕開き・購入の下窓・ラボの背景だけ", () => {
  // 2027-01-01 に .sky という名前がぶつかり、予定ページ全体に赤い背景がかぶさった
  const fixed = [...read("public/site.css").matchAll(/^\.([a-z-]+)\{[^}]*position:fixed/gm)].map((m) => m[1]);
  assert.deepEqual(fixed.sort(), ["intro", "lab-sky", "sheet"]);
  // 幕は intro.js が作り、終われば外す。ページの中で同じ名前を使うと、画面全体にかぶさる
  for (const f of ["index", "question", "pass", "labs", "almanac"]) assert.doesNotMatch(read(`public/${f}.html`), /class="(?:[^"]* )?intro[ "]/);
});

test("市場: 株と経済の数字が先に来て、いつの・誰の数字かを添え、予想や推奨を書かない", () => {
  const html = read("public/index.html"), js = read("public/site.js");
  const order = ['id="now"', 'id="companies"', 'id="countries"', 'id="next-event"', 'id="reference-history"', 'id="timeline-canvas"', 'id="source-directory"'].map((x) => html.indexOf(x));
  assert.ok(order.every((x, i) => x > (order[i - 1] ?? 0)), order.join());
  for (const value of ["順位ではありません", "データ利用状況", "投資助言ではありません"]) assert.ok(html.includes(value), value);
  // 発行元が求める表示
  for (const value of ["FRB H.15", "BLS.gov cannot vouch for the data", "で無料で見られます。Source: ECB statistics.", "SEC EDGAR", "CC BY 4.0", "株価は載せていません"]) assert.ok(js.includes(value), value);
  assert.doesNotMatch(html, /一時停止中|利用条件の確認中|情報取得停止|割安|買い時|売り時/);
  // 日付の入った見立てを手で書かない (古いまま残るため)
  assert.doesNotMatch(html, /時点<\/time>の見立て/);
});


test("public source directory serves only local link records through HTTP and MCP", async (t) => {
  const calls = spyFetch(t);
  const w = await worker();
  const path = "https://qaiz.test/api/sources";
  const env = untouchableEnv();
  const first = await w.fetch(new Request(path), env, ctx);
  assert.equal(first.status, 200);
  const data = await first.json() as {
    mode: string; total: number; nextOffset: number; items: { id: string; url: string }[];
  };
  assert.equal(data.mode, "primary-links");
  assert.equal(data.total, 72);
  assert.equal(data.items.length, 6);
  assert.equal(data.nextOffset, 6);
  for (const query of ["?limit=99", "?category=unknown", "?q=" + "a".repeat(81)]) {
    assert.equal((await w.fetch(new Request(path + query), env, ctx)).status, 400);
  }
  const call = (name: string, args: Record<string, unknown>) => mcp("tools/call", { name, arguments: args });
  const paged = await call("qaiz_sources", { category: "trade", offset: 1, limit: 1 });
  assert.ok(!paged.isError);
  assert.match(paged.content[0].text, /portwatch/);
  const result = await call("search", { query: "ＥＩＡ" });
  assert.match(result.content[0].text, /source:eia/);
  const entry = await call("fetch", { id: "source:eia" });
  assert.match(entry.content[0].text, /eia.gov/);
  assert.deepEqual(calls, []);
});
