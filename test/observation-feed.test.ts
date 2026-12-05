import { test } from "node:test";
import assert from "node:assert/strict";
import { OBSERVATION_FEED, fetchObservationFeed, parseObservationFeed } from "../src/public/observation-feed.ts";
import { guardFetch } from "../src/compliance/egress.ts";
import { REGISTRY } from "../src/compliance/rights.ts";

const feed = {
  schema: "research.observations/1",
  federation: "A",
  producer: "urn:gentaron:workload:a:seo",
  kind: "public-editorial",
  reviewedOn: "2026-12-06",
  expiresOn: "2026-12-20",
  items: [{
    id: "test-fomc", title: "公表予定", category: "economy", state: "scheduled",
    summary: "予定の試験データ", nextCheck: "発表を確認", eventEndOn: "2026-12-09",
    publisher: "FRB", url: "https://www.federalreserve.gov/",
    internalField: "not-published",
  }],
};

test("observation relay preserves origin and distinguishes stale and unconfirmed dates", () => {
  const initial = parseObservationFeed(feed, new Date("2026-12-05T23:00:00Z"));
  assert.equal(initial.items[0].state, "scheduled");
  assert.equal(initial.consumer, "urn:gentaron:workload:a:qaiz");
  assert.doesNotMatch(JSON.stringify(initial), /internalField|not-published/);
  assert.equal(parseObservationFeed(feed, new Date("2026-12-10T00:00:00Z")).items[0].state, "pending-confirmation");
  const expired = parseObservationFeed(feed, new Date("2026-12-21T00:00:00Z"));
  assert.equal(expired.status, "stale");
  assert.deepEqual(expired.items, []);
});

test("relay rejects mismatched labels, invalid URL and duplicate IDs", () => {
  const now = new Date("2026-12-06T00:00:00Z");
  for (const body of [
    {...feed, producer: "urn:other"}, {...feed, schema: "other"},
    {...feed, expiresOn: "2027-01-01"},
    {...feed, items: [...feed.items, ...feed.items]},
    {...feed, items: [{ ...feed.items[0], url: "http://example.test/" }]},
  ]) assert.throws(() => parseObservationFeed(body, now));
});

test("score and legacy routes cannot use the public editorial egress rule", async () => {
  const seen: unknown[][] = [];
  const inner = (async (target: unknown, init?: RequestInit) => {
    seen.push([target, init?.method, (init?.headers as Record<string,string>).Accept,
      Object.keys(init?.headers ?? {}), init?.redirect]);
    return Response.json({ ...feed, reviewedOn: "2020-12-06", expiresOn: "2020-12-20" });
  }) as typeof fetch;
  const fetcher = guardFetch(inner, REGISTRY);
  await assert.rejects(fetcher(OBSERVATION_FEED + "?extra=1"));
  await assert.rejects(fetcher(new URL("/api/intelligence", OBSERVATION_FEED)));
  await assert.rejects(fetcher(OBSERVATION_FEED, { method: "POST" }));
  await assert.rejects(fetcher("https://other.example/api/observations"));
  assert.equal((await fetchObservationFeed(fetcher)).status, "stale");
  await fetcher(new Request(OBSERVATION_FEED, { headers: { Authorization: "Bearer fixture-token", Cookie: "fixture=1" } }));
  assert.equal(seen.length, 2);
  for (const record of seen) assert.deepEqual(record, [OBSERVATION_FEED, "GET", "application/json", ["Accept"], "manual"]);
  await assert.rejects(fetchObservationFeed(async () =>
    new Response("x".repeat(32_769), { headers: { "content-type": "application/json" } })));
});


test("trade and energy observations pass through the public relay", () => {
  const now = new Date("2026-12-06T03:00:00Z");
  const items = (["trade", "energy"] as const).map((category) => ({
    ...feed.items[0], category, id: "test-" + category,
  }));
  assert.deepEqual(parseObservationFeed({ ...feed, items }, now).items.map((item) => item.category), ["trade", "energy"]);
});

test("publication dates are preserved while unknown dates stay missing and future claims are rejected", () => {
  const now = new Date("2026-12-06T00:00:00Z");
  const entry = { ...feed.items[0], state: "published", eventEndOn: null };
  const observed = (publishedOn?: string) => ({ ...feed, items: [{ ...entry, publishedOn }] });
  assert.equal(parseObservationFeed(observed("2026-12-02"), now).items[0].publishedOn, "2026-12-02");
  assert.equal(parseObservationFeed(observed(), now).items[0].publishedOn, null);
  assert.throws(() => parseObservationFeed(observed("2026-12-07"), now), /future publication date/);
});
