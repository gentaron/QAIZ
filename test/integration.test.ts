import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Script } from "node:vm";
import {
  UNIFIED_SCHEMA, WORLD_SCHEMA, DEFAULT_WORLD_URL, WORLD_STALE_AFTER_MS,
  fetchWorldFeed, buildUnifiedObservation, worldSourceUrl,
} from "../src/integration.ts";

const NOW = Date.parse("2026-11-19T04:00:00Z");
const stamp = (ms: number) => new Date(ms).toISOString();
const payload = (overrides: Record<string, unknown> = {}) => ({
  schema: WORLD_SCHEMA,
  system: "UNDERCURRENT",
  generatedAt: stamp(NOW - 60_000),
  sourceCoverage: { up: 12, total: 14, excluded: 6 },
  events: [{
    id: "uc-abcd1234", title: "Major outage reported", category: "infrastructure",
    categoryLabel: "社会インフラ", impact: 90,
    at: NOW - 2 * 60_000,
    availableAt: stamp(NOW - 60_000),
    verificationStatus: "unverified", sourceSystem: "UNDERCURRENT",
    sourceCount: 2, publisherCount: 1, corroborationStatus: "single-publisher-domain",
    caution: "一次情報で確認してください。",
    evidence: [{ source: "hatena", title: "Original report", url: "https://example.org/article", ts: NOW - 2 * 60_000 }],
  }],
  ...overrides,
});
const provider = (data: unknown, init: ResponseInit = {}) => (async () =>
  new Response(JSON.stringify(data), {
    status: init.status ?? 200,
    headers: { "Content-Type": "application/json", ...Object.fromEntries(new Headers(init.headers)) },
  })) as typeof fetch;

test("統合: 真偽未検証を維持し、出典と観測時刻を保持する", async () => {
  const got = await fetchWorldFeed(undefined, NOW, provider(payload()));
  assert.equal(got.status, "ok");
  assert.equal(got.events.length, 1);
  assert.equal(got.events[0].status, "unverified");
  assert.equal(got.events[0].sourceCount, 2);
  assert.equal(got.events[0].publisherCount, 1, "2媒体も、独立した2社の確認とは限らない");
  assert.equal(got.events[0].evidence[0].url, "https://example.org/article");
  assert.equal(got.coverage?.excluded, 6);
});

test("統合: 古いニュースは鮮度注意にし、新しいニュースに見せない", async () => {
  const old = NOW - WORLD_STALE_AFTER_MS - 60_000;
  const d = payload({
    generatedAt: stamp(old),
    events: [{ ...payload().events[0], availableAt: stamp(old) }],
  });
  const got = await fetchWorldFeed(DEFAULT_WORLD_URL, NOW, provider(d));
  assert.equal(got.status, "stale");
  assert.ok(got.ageHours! > 9);
});

test("統合: 不正フィード・未来時刻は拒否し、QAIZ単体は止めない", async () => {
  for (const x of [
    { ...payload(), schema: "other/999" },
    { ...payload(), generatedAt: stamp(NOW + 24 * 3_600_000) },
  ]) {
    const got = await fetchWorldFeed(undefined, NOW, provider(x));
    assert.equal(got.status, "invalid");
    assert.deepEqual(got.events, []);
  }
  const offline = await fetchWorldFeed(undefined, NOW, (async () => {
    throw new Error("network down");
  }) as typeof fetch);
  assert.equal(offline.status, "unavailable");
  const noMarket = buildUnifiedObservation(null, null, offline, NOW);
  assert.equal(noMarket.schema, UNIFIED_SCHEMA);
  assert.equal(noMarket.sources.qaiz.status, "unavailable");
  assert.equal(noMarket.sources.undercurrent.status, "unavailable");
  assert.equal(noMarket.boundaries.worldToMarketFactors, "disabled");
  assert.equal(noMarket.boundaries.physicalToMarketFactors, "disabled");
});

test("統合: 秘密URLや内部ネットワークへの任意転送を認めない", () => {
  assert.equal(worldSourceUrl(undefined), DEFAULT_WORLD_URL);
  assert.throws(() => worldSourceUrl("http://undercurrent.netlify.app/api/intelligence"));
  assert.throws(() => worldSourceUrl("https://127.0.0.1/api/intelligence"));
  assert.throws(() => worldSourceUrl("https://localhost/api/intelligence"));
  assert.throws(() => worldSourceUrl("https://internal.example/api/intelligence?redirect=1"));
  assert.throws(() => worldSourceUrl("https://good.example/private"));
});

test("統合: HTMLと追加スクリプトの構文・導線が壊れていない", () => {
  const html = readFileSync("legacy/public/index.html", "utf8");
  const script = readFileSync("legacy/public/unified.js", "utf8");
  assert.match(html, /\["unified", "統合観測", viewUnified\]/);
  assert.match(html, /src="\/unified.js"/);
  assert.match(html, /href="\/unified.css"/);
  new Script(script);
  const inline = [...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g)];
  assert.ok(inline.length > 0);
  for (const m of inline) new Script(m[1]);
});


test("統合: Cloudflare対応のmanualリダイレクトを使い3xx転送先へ移動しない", async () => {
  let init: RequestInit | undefined;
  const received = await fetchWorldFeed(undefined, NOW, (async (_url, options) => {
    init = options;
    return new Response(null, { status: 302, headers: { Location: "https://example.net/private" } });
  }) as typeof fetch);
  assert.equal(init?.redirect, "manual");
  assert.equal(received.status, "unavailable");
  assert.equal(received.note, "UNDERCURRENT API HTTP 302");
});


test("統合: 急上昇トレンドは独立の相対スコアとして受け取る", async () => {
  const got = await fetchWorldFeed(undefined, NOW, provider(payload({
    trends: [
      { id: "aura", term: "aura farming", language: "en", category: "meme",
        trendScore: 100, velocity: 3.5, sourceCount: 3, sources: ["reddit", "bluesky", "mastodon"],
        status: "surge", firstSeenAt: stamp(NOW - 4 * 3_600_000), availableAt: stamp(NOW - 60_000) },
      { id: "bad", term: "<script>alert(1)</script>", trendScore: 999,
        sourceCount: 999, status: "new", availableAt: stamp(NOW - 60_000) },
    ],
  })));
  assert.equal(got.status, "ok");
  assert.equal(got.trends.length, 2);
  assert.equal(got.trends[0].trendScore, 100);
  assert.equal(got.trends[0].sourceCount, 3);
  assert.equal(got.trends[1].trendScore, null, "相対スコアの範囲外を破棄");
  assert.equal(got.trends[1].sourceCount, 14, "異常な媒体数を上限で止める");
  const d = buildUnifiedObservation(null, null, got, NOW);
  assert.equal(d.world.trends.length, 2);
  assert.equal(d.boundaries.scoreComparability, "none");
  assert.match(readFileSync("legacy/public/unified.js", "utf8"), /esc\(t.term\)/, "出所不明の投稿文字列をHTMLへ直接挿入しない");
});
