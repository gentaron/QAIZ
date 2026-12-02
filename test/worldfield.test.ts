import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { buildState, stateChange, SCHEMA, MAX_TRENDS } from "../src/worldfield/state.ts";
import type { State } from "../src/worldfield/state.ts";
import { capture, history, PREFIX } from "../src/worldfield/archive.ts";
import { PHYSICAL_CRON } from "../src/crons.ts";
import type { FederatedTrend, WorldFeed } from "../src/integration.ts";
import type { Env, Snapshot } from "../src/types.ts";

const DAY = 86_400_000, NOW = Date.parse("2026-11-24T00:23:00Z");
const stamp = (t: number) => new Date(t).toISOString();
const offline: WorldFeed = { status: "unavailable", generatedAt: null, ageHours: null, sourceUrl: "https://example.com", note: "", coverage: null, events: [], trends: [] };
const trend = (i: number, availableAt: string): FederatedTrend => ({
  id: String(i), term: "x" + i, language: "en", category: "test", trendScore: 50, velocity: i % 2 ? 2 : -1,
  sourceCount: 1, sources: ["test"], status: "new", firstSeenAt: null, availableAt,
});

/** DO の代わりにメモリ上のストアを持つ最小の Env (test/pit.test.ts と同じ形) */
function fakeEnv() {
  const store = new Map<string, unknown>();
  const stub = {
    fetch: async (_u: string, init?: { body?: string }) => {
      const r = JSON.parse(init?.body ?? "{}") as { op: string; key?: string; keys?: string[]; value?: unknown };
      let payload: unknown = { error: "unknown op" };
      if (r.op === "get") payload = { value: store.get(r.key!) ?? null };
      if (r.op === "put") { store.set(r.key!, r.value); payload = { ok: true }; }
      if (r.op === "mget") payload = { values: Object.fromEntries((r.keys ?? []).filter((k) => store.has(k)).map((k) => [k, store.get(k)])) };
      return new Response(JSON.stringify(payload), { status: 200 });
    },
  };
  const env = { STORE: { idFromName: () => ({}), get: () => stub } } as unknown as Env;
  return { env, store };
}

test("欠けたソースは null のまま。中立値や恐怖スコアに化けない", () => {
  const s = buildState(null, offline, null, NOW);
  assert.equal(s.schema, SCHEMA);
  assert.ok(Object.values(s.features).every((f) => f.value === null));
  assert.deepEqual(s.trends, []);
  assert.ok(stateChange(s, s).deltas.every((d) => d.points === null));
});

test("世界の幅は世界の行だけを使い、未来時刻のスナップショットは使わない", () => {
  const b = { scope: "グローバル", count: 100, evaluated200: 90, pctAbove200dma: 60, advancers: 55, decliners: 35 };
  const m = { generatedAt: stamp(NOW - 1000), breadth: [{ ...b, scope: "US", pctAbove200dma: 10 }, b] } as unknown as Omit<Snapshot, "records" | "outlook">;
  const s = buildState(m, offline, null, NOW);
  assert.equal(s.features.breadth200.value, 0.6);
  assert.equal(s.features.upShare.value, 55 / 90);
  assert.equal(buildState({ ...m, generatedAt: stamp(NOW + 1) }, offline, null, NOW).features.breadth200.value, null);
});

test("観測時刻より後に使えるようになったトレンドは、特徴量にも生の記録にも入らない", () => {
  const w: WorldFeed = { ...offline, status: "ok", generatedAt: stamp(NOW - 1000), trends: Array.from({ length: 6 }, (_, i) => trend(i, stamp(NOW + 1))) };
  const future = buildState(null, w, null, NOW);
  assert.equal(future.features.attention.value, null);
  assert.equal(future.trends.length, 0, "未来の行が生の記録に残っている");
  w.trends = w.trends.map((t) => ({ ...t, availableAt: stamp(NOW - 1000) }));
  const ok = buildState(null, w, null, NOW);
  assert.equal(ok.features.attention.value, 0.5);
  assert.equal(ok.features.trendSurge.value, 0.5);
  assert.equal(ok.trends.length, 6);
  assert.equal(ok.worldGeneratedAt, stamp(NOW - 1000));
  w.status = "stale";
  assert.equal(buildState(null, w, null, NOW).features.attention.value, null);
});

test("生のトレンドは上限で切り、出典 URL などは持たない (1 日 1 値が DO の 128 KiB に収まる)", () => {
  const w: WorldFeed = { ...offline, status: "ok", generatedAt: stamp(NOW - 1000), trends: Array.from({ length: 80 }, (_, i) => trend(i, stamp(NOW - 1000))) };
  const s = buildState(null, w, null, NOW);
  assert.equal(s.trends.length, MAX_TRENDS);
  assert.ok(!("sources" in s.trends[0]));
  assert.ok(new TextEncoder().encode(JSON.stringify(s)).length < 64 * 1024);
});

test("前回差は比率のポイント差で、片方が欠ければ null", () => {
  const a = buildState(null, offline, null, NOW), b = buildState(null, offline, null, NOW + DAY);
  a.features.breadth200 = { value: 0.4, n: 100, sourceAt: null, reason: "" };
  b.features.breadth200 = { value: 0.45, n: 100, sourceAt: null, reason: "" };
  const d = stateChange(a, b).deltas;
  assert.equal(d.find((x) => x.key === "breadth200")!.points, 5);
  assert.equal(d.find((x) => x.key === "upShare")!.points, null);
});

test("記録: その UTC 日の初回だけを書き、後の回は上書きしない (先勝ち)", async () => {
  const { env, store } = fakeEnv();
  let calls = 0;
  const obs = async (_e: Env, now: number): Promise<State> => { calls++; return buildState(null, offline, null, now); };
  assert.equal(await capture(env, NOW, obs), "written");
  const first = store.get(PREFIX + "2026-11-24") as State;
  assert.equal(first.observedAt, stamp(NOW));
  assert.equal(await capture(env, NOW + 3 * 3_600_000, obs), "exists");
  assert.equal((store.get(PREFIX + "2026-11-24") as State).observedAt, stamp(NOW), "先の観測が上書きされた");
  assert.equal(calls, 1, "記録済みの日に UNDERCURRENT を取りに行っている");
  // 翌日は新しい枠
  assert.equal(await capture(env, NOW + DAY, obs), "written");
});

test("記録: 観測が日付を跨いだら今日の枠に書かない (昨日の観測として偽らない)", async () => {
  const { env, store } = fakeEnv();
  const late = Date.parse("2026-11-24T23:59:59Z");
  const obs = async (): Promise<State> => buildState(null, offline, null, late + 2000);
  assert.equal(await capture(env, late, obs), "clock-skew");
  assert.equal(store.size, 0);
});

test("履歴: 欠損日を埋めず、未来の終端と不正な日付を拒む", async () => {
  const { env, store } = fakeEnv();
  store.set(PREFIX + "2026-11-22", buildState(null, offline, null, NOW - 2 * DAY));
  store.set(PREFIX + "2026-11-24", buildState(null, offline, null, NOW));
  const h = await history(env, "2026-11-24", 3, NOW + 3_600_000);
  assert.equal(h.count, 2);
  assert.deepEqual(h.missingDates, ["2026-11-23"]);
  assert.equal(h.previousEnd, "2026-11-21");
  await assert.rejects(history(env, "2026-11-25", 3, NOW), RangeError);
  await assert.rejects(history(env, "2026-02-30", 3, NOW), RangeError);
  assert.equal((await history(env, "2026-11-24", 999, NOW + 3_600_000)).days, 30);
});

test("配線: cron は 2 本のまま。World Field は物理データの cron に相乗りする", () => {
  const toml = fs.readFileSync(path.join(import.meta.dirname, "..", "wrangler.toml"), "utf8");
  const crons = /crons\s*=\s*\[([^\]]*)\]/.exec(toml)![1].split(",").map((s) => s.trim()).filter(Boolean);
  assert.equal(crons.length, 2, "cron が増えている (CLAUDE.md: 2 本)");
  const src = fs.readFileSync(path.join(import.meta.dirname, "..", "src", "index.ts"), "utf8");
  const block = src.slice(src.indexOf("if (c.cron === PHYSICAL_CRON)"), src.indexOf("ctx.waitUntil(runPipeline(env))"));
  assert.ok(block.includes("captureWorldField"), "物理 cron から World Field が記録されていない");
  assert.ok(toml.includes(`"${PHYSICAL_CRON}"`));
});

test("研究 (予測モデル) は Worker に置かない。lab の R003 にある", () => {
  const dir = path.join(import.meta.dirname, "..", "src", "worldfield");
  assert.deepEqual(fs.readdirSync(dir).sort(), ["archive.ts", "state.ts"]);
});
