import assert from "node:assert/strict";
import test from "node:test";
import { fetchEcbHistory, fetchEcbReference, parseEcbHistory, parseEcbReference } from "../src/market/ecb-reference.ts";
import { REGISTRY, decide } from "../src/compliance/rights.ts";

const now = "2026-12-06T12:00:00.000Z";
const header = "FREQ,CURRENCY,CURRENCY_DENOM,EXR_TYPE,EXR_SUFFIX,TIME_PERIOD,OBS_VALUE,TITLE";
const yen = 'D,JPY,EUR,SP00,A,2026-12-01,160,"test, fixture"';
const usd = "D,USD,EUR,SP00,A,2026-12-04,1.1,test";
const previous = "D,USD,EUR,SP00,A,2026-12-03,1.0,test";
const csv = [header, previous, yen, usd].join("\r\n");

test("reference rates retain source and dates, expose missing currencies and compute change", () => {
  const result = parseEcbReference(csv, now);
  assert.equal(result.base, "EUR");
  assert.equal(result.retrievedAt, now);
  assert.equal(result.rates[0].observedOn, "2026-12-04");
  assert.equal(result.rates[0].previousObservedOn, "2026-12-03");
  assert.ok(Math.abs(result.rates[0].changePct! - 10) < 1e-9);
  assert.equal(result.rates[1].changePct, null);
  assert.equal(result.rates[2].rate, null);
  assert.equal(parseEcbReference(csv, "2026-12-10T00:00:00Z").rates[1].stale, true);
});

test("malformed, future, duplicate and out-of-scope samples fail closed", () => {
  for (const sample of [usd.replace("2026-12-04", "2026-12-07"), usd.replace("12-04", "11-31"),
    usd.replace(",EUR,", ",USD,"), usd.replace(",SP00,", ",SP01,"), usd.replace(",1.1,", ",Infinity,"),
    usd + "\n" + usd]) {
    assert.throws(() => parseEcbReference(header + "\n" + sample, now));
  }
});

test("connector accepts only a bounded CSV response at the fixed ECB URL", async () => {
  const result = await fetchEcbReference(async (url) => {
    assert.equal(new URL(String(url)).host, "data-api.ecb.europa.eu");
    assert.match(String(url), /lastNObservations=2/);
    return new Response(csv.replaceAll("2026-", "2020-"), { headers: { "content-type": "text/csv; charset=utf-8" } });
  });
  assert.equal(result.rates[1].rate, 160);
  await assert.rejects(fetchEcbReference(async () => new Response("<html>error</html>")));
  await assert.rejects(fetchEcbReference(async () => new Response("x".repeat(33_000),
    { headers: { "content-type": "text/csv" } })), /size limit/);
});

test("ECB needs both source and surface approvals, and MCP is separately gated", () => {
  const registry = structuredClone(REGISTRY);
  // 所有者が確認する前の状態から始める (出荷している台帳に左右されない)
  Object.assign(registry.sources.find(({ id }) => id === "ecb-reference-rates")!, { licenseStatus: "unverified", mcpDistribution: "blocked", reviewer: null, reviewedAt: null, evidence: [] });
  const path = "/api/reference-rates";
  assert.equal(decide(path, "publish", registry).allowed, false);
  const source = registry.sources.find(({ id }) => id === "ecb-reference-rates")!;
  const proof = { reviewer: "Fixture", reviewedAt: "2026-12-06", evidence: ["fixture-only"] };
  Object.assign(source, proof, { licenseStatus: "cleared", automatedAccess: "allowed", commercialUse: "allowed", redistribution: "allowed" });
  assert.equal(decide(path, "publish", registry).allowed, false);
  Object.assign(registry.features[`public-curation:${path}`], proof, { status: "cleared" });
  assert.equal(decide(path, "publish", registry).allowed, true);
  assert.equal(decide(path, "mcp", registry).allowed, false);
  assert.equal(decide("/api/fx", "publish", registry).allowed, false);
});

test("ECB chart history is bounded, labels units, and preserves explicit missing values", async () => {
  const older = previous.replace("2026-12-03", "2026-08-01");
  const missing = previous.replace(",1.0,", ",,");
  const history = parseEcbHistory([header, usd, yen, missing, older].join("\n"), now);
  assert.equal(history.schema, "qaiz.reference-rates-history/1");
  assert.equal(history.base, "EUR");
  assert.deepEqual(history.series[1].points, [{ date: "2026-12-03", value: null }, { date: "2026-12-04", value: 1.1 }]);
  assert.throws(() => parseEcbHistory([header, usd.replace(",USD,", ",CHF,")].join("\n"), now), /Unexpected ECB series/);
  assert.throws(() => parseEcbHistory([header, usd, missing, missing].join("\n"), now), /Duplicate ECB observation/);
  const document = await fetchEcbHistory(async (input, init) => {
    const request = new URL(String(input));
    assert.equal(request.host, "data-api.ecb.europa.eu");
    assert.match(request.pathname, /D\.JPY\+USD\.EUR\.SP00\.A$/);
    assert.equal(request.searchParams.get("lastNObservations"), "66");
    assert.equal(init?.redirect, "error");
    return new Response([header, usd.replace("2026-12-04", new Date().toISOString().slice(0,10))].join("\n"),
      { headers: { "content-type": "text/csv" } });
  });
  assert.equal(document.series[1].points.at(-1)?.value, 1.1);
  await assert.rejects(fetchEcbHistory(async () => new Response("x".repeat(100_000),
    { headers: { "content-type": "text/csv" } })), /size limit/);
});

test("the history surface requires its own review and cannot be distributed by MCP", () => {
  const registry = structuredClone(REGISTRY);
  // 所有者が確認する前の状態から始める (出荷している台帳に左右されない)
  Object.assign(registry.sources.find(({ id }) => id === "ecb-reference-rates")!, { licenseStatus: "unverified", mcpDistribution: "blocked", reviewer: null, reviewedAt: null, evidence: [] });
  const path = "/api/reference-rates/history";
  const proof = { reviewer: "Fixture", reviewedAt: "2026-12-06", evidence: ["fixture-only"] };
  assert.equal(decide(path, "publish", registry).allowed, false);
  Object.assign(registry.sources.find((row) => row.id === "ecb-reference-rates")!, proof,
    { licenseStatus: "cleared", automatedAccess: "allowed", commercialUse: "allowed", redistribution: "allowed" });
  Object.assign(registry.features["public-curation:/api/reference-rates"], proof, { status: "cleared" });
  assert.equal(decide(path, "publish", registry).allowed, false);
  Object.assign(registry.features[`public-curation:${path}`], proof, { status: "cleared" });
  assert.equal(decide(path, "publish", registry).allowed, true);
  assert.equal(decide(path, "mcp", registry).allowed, false);
});
