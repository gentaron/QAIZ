import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { canonicalJson } from "../src/frontier.ts";
import { buildQuestionDocument } from "../src/one-question/index.ts";
import type { Observation } from "../src/one-question/questions.mjs";
import { dispatch } from "../src/mcp.ts";
import { decide } from "../src/compliance/rights.ts";

const now = new Date("2026-12-03T09:00:00Z");
const sources = new Map([
  ["lab-a", { upstreamPool: "publisher-a" }],
  ["lab-b", { upstreamPool: "publisher-b" }],
]);
const observations: Observation[] = [
  ["aaaa", "lab-a", "Proof assistant study"],
  ["bbbb", "lab-b", "Riemann hypothesis seminar"],
].map(([id, source_id, title]) => ({
  id: "obs_" + id, source_id, source_record_id: id, title, kind: "research", domain: "math-physics",
  original_url: "https://example.org/" + id, topics: [], url_keys: [id],
  evidence_status: "observed", first_seen_at: "2026-12-03T08:00:00Z", event_at: "2026-12-03T08:00:00Z",
}));

test("1Q retains the One Question contract and selects a single lead", async () => {
  const all = await buildQuestionDocument("questions", now, observations, sources);
  const today = await buildQuestionDocument("today", now, [...observations].reverse(), sources);
  assert.equal(all.schema, "onequest1on.questions/1");
  assert.equal(today.schema, "onequest1on.today/1");
  assert.equal(today.date, "2026-12-03");
  assert.equal(today.abstained, false);
  assert.deepEqual(today.items, all.items.slice(0, 1));
  const [lead] = today.items;
  assert.equal(lead.role, "lead");
  assert.ok(lead.premise.length && lead.assumption && lead.counterargument && lead.falsification && lead.next_observation);
  assert.equal(new Set(lead.evidence.map((item) => item.source_id)).size, 2);
  assert.equal(today.items_sha256, createHash("sha256").update(canonicalJson(today.items)).digest("hex"));
});

test("1Q abstains for unreviewed input, duplicate origins, or future observations", async () => {
  const noData = await buildQuestionDocument("today", now);
  assert.deepEqual(noData.items, []);
  assert.equal(noData.abstained, true);
  assert.deepEqual(noData.sources.map((source) => source.status), ["blocked", "blocked"]);
  const [a, b] = observations;
  for (const second of [
    { ...b, evidence_status: "idea" },
    { ...b, url_keys: a.url_keys },
    { ...b, first_seen_at: "2026-12-04T00:00:00Z" },
    { ...b, event_at: "2026-12-04T00:00:00Z" },
  ]) {
    assert.equal((await buildQuestionDocument("today", now, [a, second], sources)).abstained, true);
  }
});

test("1Q public MCP uses the rights-filtered API and has no private GV tools", async () => {
  const requested: string[] = [];
  const get = async (path: string) => {
    requested.push(path);
    return Response.json(await buildQuestionDocument("today", now));
  };
  const allowed = (path: string) => decide(path, "mcp").allowed;
  const tools = await dispatch({ jsonrpc: "2.0", id: 1, method: "tools/list" }, get, allowed) as {
    result: { tools: { name: string }[] };
  };
  const names = tools.result.tools.map((tool) => tool.name);
  assert.ok(names.includes("qaiz_1q_today"));
  assert.ok(names.includes("qaiz_1q_questions"));
  assert.ok(!names.some((name) => name.startsWith("gv_")));
  const output = await dispatch({
    jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "qaiz_1q_today" },
  }, get, allowed);
  assert.deepEqual(requested, ["/api/1q/today"]);
  assert.match(JSON.stringify(output), /onequest1on.today\/1/);
  assert.equal(allowed("/api/gv/search"), false);
  assert.equal(allowed("/api/unified"), false);
});

test("the public market edition supplies topical and independent evidence to 1Q", async () => {
  const editionTime = new Date("2026-12-06T10:00:00Z");
  const all = await buildQuestionDocument("questions", editionTime);
  const today = await buildQuestionDocument("today", editionTime);
  assert.equal(all.abstained, false);
  assert.deepEqual(today.items, all.items.slice(0, 1));
  assert.equal(all.market_context.items.filter((row) => row.state === "reported").length, 11);
  assert.equal(all.market_context.items.filter((row) => row.state === "scheduled").length, 7);
  assert.equal(new Set(all.market_context.items.map((row) => row.id)).size, all.market_context.items.length);
  const facts = new Map(all.market_context.items.filter((row) => row.state === "reported").map((row) => [row.url, row]));
  assert.equal(all.items.filter((q) => q.frame_id.startsWith("market-")).length, 4);
  for (const question of all.items) {
    assert.ok(new Set(question.evidence.map((row) => row.source_id)).size >= 2);
    assert.ok(question.evidence.every((row) => facts.get(row.original_url)?.sourceId === row.source_id && row.evidence_status === "reported"));
  }

  const nextWeek = await buildQuestionDocument("today", new Date("2026-12-11T13:00:00Z"));
  assert.equal(nextWeek.market_context.items.find((row) => row.id === "us-fed-dec")?.state, "pending-confirmation");
  assert.ok(nextWeek.items.every((row) => row.evidence.every((e) => facts.has(e.original_url))));
  for (const cutoff of ["2026-12-06T08:28:59Z", "2026-12-21T00:00:00Z"]) {
    const outside = await buildQuestionDocument("today", new Date(cutoff));
    assert.equal(outside.abstained, true);
    assert.deepEqual(outside.market_context.items, []);
  }
});
