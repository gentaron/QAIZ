import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { guardFetch } from "../src/compliance/egress.ts";
import { REGISTRY, sourceAllows, featureCleared, validateRegistry, type SourceRights, type RightsRegistry } from "../src/compliance/rights.ts";

const vectors = JSON.parse(readFileSync(new URL("../configs/rights_test_vectors.json", import.meta.url), "utf8")) as {base: Partial<SourceRights>; cases: {name: string; patch: object; allowed: boolean}[]};
test("rights parity: shared lifecycle and malformed input cases", () => {
  for (const v of vectors.cases) {
    const s = { ...REGISTRY.sources[0], ...vectors.base, ...v.patch } as SourceRights;
    for (const use of ["collect","publish","mcp"] as const) assert.equal(sourceAllows(s,use),v.allowed,v.name);
    const f = { ...s, status: "cleared" } as unknown as RightsRegistry["features"][string];
    assert.equal(featureCleared({...REGISTRY, features: {sample: f}}, "sample"),v.allowed,v.name);
  }
});
test("rights registry rejects malformed root, duplicates, unknown fields and missing lifecycle", () => {
  assert.equal(validateRegistry(REGISTRY),REGISTRY);
  const s = REGISTRY.sources[0];
  for (const bad of [{}, {...REGISTRY, policy:"allow"}, {...REGISTRY,sources:[s,s]},
    {...REGISTRY,sources:[{...s,hosts:["https://example.org"]}]}, {...REGISTRY,sources:[{...s,extra:true}]},
    {...REGISTRY,sources:[{...s,...vectors.base,expiresAt:null}]}]) assert.throws(()=>validateRegistry(bad));
});

test("egress rechecks permission after the guard is created", async () => {
  const reg = structuredClone(REGISTRY);
  const s = { ...reg.sources[0], ...vectors.base } as SourceRights;
  reg.sources = [s];
  let calls = 0;
  const guarded = guardFetch((async () => { calls++; return new Response("ok"); }) as typeof fetch,reg);
  const url = "https://" + s.hosts[0] + "/";
  await guarded(url);
  assert.equal(calls,1);
  s.revokedAt = "2024-03-01";
  await assert.rejects(guarded(url), /egress blocked/);
  assert.equal(calls,1);
});
