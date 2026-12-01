import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { buildFeed, experimentItem, regimeItem, withItemsSha256, FEED_SCHEMA } from "../src/feed.ts";
import { canonicalJson, sha256Hex } from "../src/frontier.ts";
import type { Regime } from "../src/types.ts";

/*
 * feed はネットワークへの出口。ここで守ることは 3 つ:
 *   - 形 (gentaron.feed/1) が崩れない
 *   - 合成データの結論を市場の主張として流さない (draft)
 *   - 予測・推奨の語を混ぜない (地形の記述だけ)
 */

const regime: Regime = {
  asOf: "2026-11-10",
  trend: "bull",
  trendConfidence: 0.7,
  trendStrength: 0.7,
  scope: { trend: "US", volatility: "US", riskAppetite: "global" },
  regional: [],
  volatility: "normal",
  riskAppetite: "risk-on",
  evidence: [{ name: "S&P500 対 200日線", value: 1.04, reading: "上" }],
  playbook: ["押し目は浅い"],
};

test("regime item is an observation with a link to the live endpoint", () => {
  const item = regimeItem(regime, "https://qaiz.example.workers.dev/");
  assert.equal(item.evidence, "observed");
  assert.equal(item.url, "https://qaiz.example.workers.dev/api/regime");
  assert.match(item.title, /上昇トレンド・平常ボラ・リスクオン/);
  assert.match(item.summary ?? "", /予測ではない/);
  for (const word of ["勝てる", "有望", "儲かる", "買い推奨"]) assert.ok(!JSON.stringify(item).includes(word));
});

test("synthetic experiments are drafts, real ones are observations, never verified", () => {
  const base = { experiment_id: "R001", title: "モメンタム", status: "SUCCESS", conclusion: "差は無い", evidence_level: "no evidence", created_at: "2026-11-01T00:00:00Z", n_tests_run: 3 };
  assert.equal(experimentItem({ ...base, data_is_synthetic: true }).evidence, "draft");
  assert.equal(experimentItem({ ...base, data_is_synthetic: false }).evidence, "observed");
  assert.match(experimentItem(base).title, /no evidence/);
});

test("feed envelope and the committed research/feed.json have the network shape", () => {
  const feed = buildFeed([regimeItem(regime, "http://localhost:8787")], "2026-11-11T00:00:00Z");
  assert.equal(feed.schema, FEED_SCHEMA);
  assert.equal(feed.items.length, 0, "non-https links are dropped");
  const committed = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "research", "feed.json"), "utf8"));
  assert.equal(committed.schema, FEED_SCHEMA);
  assert.equal(committed.repo, "QAIZ");
  assert.ok(Array.isArray(committed.items));
});

test("feed carries items_sha256 that detects any change to items (gentaron.interchange/1 L4)", async () => {
  const committed = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "research", "feed.json"), "utf8"));
  assert.equal(committed.items_sha256, await sha256Hex(canonicalJson(committed.items)));
  const feed = await withItemsSha256(buildFeed([regimeItem(regime, "https://minaeureka.fyi")], "2026-11-11T00:00:00Z"));
  assert.equal(feed.items_sha256, await sha256Hex(canonicalJson(feed.items)));
  const tampered = { ...feed.items[0], title: feed.items[0].title + "。" };
  assert.notEqual(feed.items_sha256, await sha256Hex(canonicalJson([tampered])));
});
