import test from "node:test";
import assert from "node:assert/strict";
import { auditExternalObservations, type ExternalObservation } from "../src/research/evidence-gate.ts";

const valid: ExternalObservation = {
  id:"shipping-2026-11-10",sourceUrl:"https://example.org/observations/ship",
  publishedAt:"2026-11-09T13:00:00Z",availableAt:"2026-11-09T13:05:00Z",
  fetchedAt:"2026-11-09T14:00:00Z",value:0,unit:"index-point"
};
const asOf="2026-11-10T00:00:00Z";
test("external data: accepts a real source and preserves meaningful zero values",()=>{
  const out=auditExternalObservations([valid],asOf);
  assert.equal(out.accepted.length,1);
  assert.equal(out.accepted[0].value,0);
  assert.deepEqual(out.rejected,[]);
});
test("external data: blocks future data and invalid availability chronology",()=>{
  const out=auditExternalObservations([
    {...valid,id:"future",fetchedAt:"2026-11-12T00:00:00Z"},
    {...valid,id:"pre-public",availableAt:"2026-11-01T00:00:00Z"}
  ],asOf);
  assert.equal(out.accepted.length,0);
  assert.match(out.rejected[0].reasons.join(" "),/lookahead/);
  assert.match(out.rejected[1].reasons.join(" "),/publication/);
});
test("external data: blocks duplicates, internal links, NaN and missing units",()=>{
  const out=auditExternalObservations([
    valid, {...valid,sourceUrl:"https://127.0.0.1/private"},
    {...valid,id:"nan",value:NaN,unit:""},
  ],asOf);
  assert.equal(out.accepted.length,1);
  assert.match(out.rejected[0].reasons.join(" "),/duplicate/);
  assert.match(out.rejected[1].reasons.join(" "),/invalid observed value/);
});
test("external data: refuses a local-date-only cutoff",()=>{
  assert.throws(()=>auditExternalObservations([valid],"2026-11-10"),/timezone-aware/);
});
