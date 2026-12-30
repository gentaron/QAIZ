import { test } from "node:test";
import assert from "node:assert/strict";
import { decide } from "../src/compliance/rights.ts";
import { deep, estimateTokens, leanText, metrics, terms } from "../src/mcp-lean.ts";
import { listTools } from "../src/mcp.ts";
import type { ApiGet } from "../src/mcp.ts";
import { buildAlmanac } from "../src/almanac/index.ts";
import { buildQuestionDocument } from "../src/one-question/index.ts";
import { publicSources } from "../src/public/source-directory.ts";

const row = (date: string, title: string, watch: string[] = []) => ({ date, time: "22:30", region: "US", title, sourceUrl: `https://e.org/${date}`, focus: watch.length > 0, watch });
const CALENDAR = { window: { from: "2026-12-06", until: "2027-03-06" }, coverage: {}, sky: [], schedule: [
  row("2027-01-13", "米 12月 消費者物価指数 (CPI)", ["サービス物価とコアの動向"]), row("2027-01-28", "FOMC 政策決定", ["政策金利の判断"]),
] };
const editionTime = new Date("2026-12-06T10:00:00Z");

/** 公開面の偽物。読まれたパスを記録する */
function api(over: Record<string, unknown> = {}) {
  const paths: string[] = [];
  const get: ApiGet = async (p) => {
    const u = new URL(p, "https://q.test");
    paths.push(u.pathname);
    if (u.pathname in over) { const v = over[u.pathname]; return v instanceof Response ? v : Response.json(v); }
    if (u.pathname === "/api/calendar") return Response.json(CALENDAR);
    if (u.pathname === "/api/sources") return Response.json(publicSources(u.searchParams));
    if (u.pathname === "/api/1q/questions") return Response.json(await buildQuestionDocument("questions", editionTime));
    if (u.pathname === "/api/almanac") return Response.json(buildAlmanac(editionTime.getTime()));
    return Response.json({ error: "x" }, { status: 503 });
  };
  return { get, paths };
}
const allowed = (p: string) => decide(p, "mcp").allowed;

test("短い形: 原典の URL と注意書きを残し、量を減らす", async () => {
  const cal = leanText("/api/calendar", JSON.stringify(CALENDAR));
  assert.match(cal, /★米 12月 消費者物価指数 \(CPI\) \| 見る所: サービス物価とコアの動向 \| https:\/\/e\.org\/2027-01-13/);
  assert.match(leanText("/api/almanac", JSON.stringify(buildAlmanac(editionTime.getTime()))), /事実でも予測でもない/);
  const doc = JSON.stringify(await buildQuestionDocument("questions", editionTime));
  const q = leanText("/api/1q/questions", doc);
  assert.match(q, /反論: /);
  assert.match(q, /これで崩れる: /);
  assert.match(q, /助言でもない/);
  assert.ok(estimateTokens(q) * 3 < estimateTokens(doc));
});

test("短い形: 期限切れを 0 件と言わず、想定外の形と対象外の面は削らない", () => {
  assert.match(leanText("/api/observations", JSON.stringify({ status: "stale", reviewedOn: "2026-12-06", expiresOn: "2026-12-20", items: [] })), /期限切れ.*0 件という意味ではない/);
  for (const raw of ['{"new":"shape"}', "[注意: 記録を読めない応答]\n{}"]) assert.equal(leanText("/api/calendar", raw), raw);
  assert.equal(leanText("/api/overview", '{"per":null}'), '{"per":null}');
});

test("深掘り: 出てきた語をたどって、最初の語が無い項目まで届く。同じ項目を二度出さない", async () => {
  const { text, stats } = await deep({ query: "物価" }, api().get, allowed);
  assert.match(text, /\[予定\].*CPI/);
  assert.match(text, /## 2 段目: 物価 → /);
  assert.ok(stats.hops >= 2 && stats.kept > 5);
  const rows = text.split("\n").filter((l) => l.startsWith("["));
  assert.equal(new Set(rows).size, rows.length);
  assert.match(text, /因果でも予測でも投資助言でもない/);
  assert.equal((await deep({ query: "物価" }, api().get, allowed)).text, text, "同じ入力なら同じ答え");
});

test("深掘り: 台帳が止めた面は読まない。読めなかった面と区別して書く", async () => {
  const { get, paths } = api();
  const { text } = await deep({ query: "物価" }, get, (p) => p !== "/api/calendar" && allowed(p));
  assert.ok(!paths.includes("/api/calendar"));
  assert.match(text, /停止中で読まなかった面: 予定/);
  assert.match(text, /読めなかった面: 観測 \(HTTP 503\)/);
  assert.ok(!text.includes("CPI)"));
  const none = api();
  assert.match((await deep({ query: "物価" }, none.get, () => false)).text, /見つからない/);
  assert.deepEqual(none.paths, []);
});

test("深掘り: 期限切れの観測は使わない。文でも聞け、空は断る", async () => {
  const stale = { "/api/observations": { status: "stale", expiresOn: "2026-12-20", items: [] } };
  assert.match((await deep({ query: "金利はどうなる" }, api(stale).get, allowed)).text, /1 段目: 金利[\s\S]*観測 \(期限切れ 2026-12-20\)/);
  await assert.rejects(deep({ query: " " }, api().get, allowed), /空/);
  assert.deepEqual(terms("FOMC 政策決定のデータを確認"), ["FOMC", "政策決定"]);
});

test("指標: CELINT と同じ形。止まっている面は測らない", async () => {
  const { get, paths } = api({ "/api/compliance": Response.json({}, { status: 500 }) });
  const m = await metrics({}, get, (p) => p !== "/api/almanac" && allowed(p), [{ name: "a" }]);
  assert.equal(m.schema, "gentaron.efficiency/1");
  assert.deepEqual(Object.keys(m), ["schema", "variant", "measuredAt", "method", "toolListTokens", "toolCount", "total", "tasks", "depth"]);
  assert.ok(!m.tasks.some((t) => t.task === "暦") && !paths.includes("/api/almanac"));
  assert.equal(m.tasks.find((t) => t.task === "権利台帳")?.error, "HTTP 500");
  assert.ok(m.total && m.total.savedPercent !== null && m.depth.hops >= 2);
});

test("道具一覧: 止まっている面の名前を案内に出さない", () => {
  const text = JSON.stringify(listTools(allowed));
  for (const path of ["/api/overview", "/api/screener", "/api/unified", "/api/forecasts"]) assert.ok(!text.includes(path), path);
  assert.match(text, /\/api\/calendar/);
});
