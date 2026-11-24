import test from "node:test";
import assert from "node:assert/strict";
import { buildState, fisherRao, stateDistance, SCHEMA } from "../src/worldfield/state.ts";
import type { State } from "../src/worldfield/state.ts";
import type { WorldFeed } from "../src/integration.ts";
import type { Snapshot } from "../src/types.ts";
import { makeRows, evaluate } from "../src/worldfield/research.ts";
const DAY=86400000, NOW=Date.parse("2026-11-24T00:35:00Z");
const stamp=(t:number)=>new Date(t).toISOString();
const offline:WorldFeed={status:"unavailable",generatedAt:null,ageHours:null,sourceUrl:"https://example.com",note:"",coverage:null,events:[],trends:[]};
function state(t:number, x:number):State {
  const s=buildState(null,offline,null,t);
  for(const key of ["breadth200","upShare"] as const)s.features[key]={value:x,n:100,sourceAt:stamp(t-1000),reason:"synthetic fixture"};
  return s;
}
test("missing sources remain null, not a neutral or fear score",()=>{
  const s=buildState(null,offline,null,NOW);
  assert.equal(s.schema,SCHEMA);
  assert.ok(Object.values(s.features).every(f=>f.value===null));
  assert.equal(stateDistance(s,s).axes[0].radians,null);
});
test("Fisher–Rao binary distance is symmetric, bounded and exact at edges",()=>{
  assert.equal(fisherRao(0,1),Math.PI);
  assert.equal(fisherRao(.4,.4),0);
  assert.equal(fisherRao(.3,.7),fisherRao(.7,.3));
  assert.throws(()=>fisherRao(-1,0));
});
test("global market breadth uses the percent denominator and ignores regional rows",()=>{
  const b={scope:"グローバル",count:100,evaluated200:90,pctAbove200dma:60,advancers:55,decliners:35};
  const m={generatedAt:stamp(NOW-1000),breadth:[{...b,scope:"US",pctAbove200dma:10},b]} as unknown as Omit<Snapshot,"records"|"outlook">;
  const s=buildState(m,offline,null,NOW);
  assert.equal(s.features.breadth200.value,.6);
  assert.equal(s.features.upShare.value,55/90);
  assert.equal(buildState({...m,generatedAt:stamp(NOW+1)},offline,null,NOW).features.breadth200.value,null);
});
test("future, stale and missing inputs cannot turn into a feature",()=>{
  const w:WorldFeed={...offline,status:"ok",generatedAt:stamp(NOW-1000),trends:Array.from({length:6},(_,i)=>({
    id:String(i),term:"x",language:"en",category:"test",trendScore:50,velocity:2,sourceCount:1,sources:["test"],
    status:"new",firstSeenAt:null,availableAt:stamp(NOW+1)
  }))};
  assert.equal(buildState(null,w,null,NOW).features.attention.value,null);
  w.trends=w.trends.map(t=>({...t,availableAt:stamp(NOW-1000)}));
  assert.equal(buildState(null,w,null,NOW).features.attention.value,.5);
  w.status="stale";
  assert.equal(buildState(null,w,null,NOW).features.attention.value,null);
});
test("no next-day label from gaps, future-dated observations or repeated source times",()=>{
  assert.equal(makeRows([state(NOW,.1),state(NOW+2*DAY,.2)]).length,0);
  const a=state(NOW,.1),b=state(NOW+DAY,.2);
  b.features.breadth200.sourceAt=a.features.breadth200.sourceAt;
  assert.equal(makeRows([a,b]).length,0);
  b.features.breadth200.sourceAt=stamp(NOW+2*DAY);
  assert.equal(makeRows([a,b]).length,0);
});
test("research comparison is chronological, deterministic, and never enables deployment",()=>{
  const states=Array.from({length:105},(_,i)=>state(NOW+i*DAY,i%2?.6:.4));
  const a=evaluate(states);
  assert.ok(a.testRows>=30);
  assert.ok(a.worldInteractions && Number.isFinite(a.worldInteractions.brier));
  assert.deepEqual(a,evaluate(states.slice().reverse()));
  assert.equal(a.deploymentApproved,false);
  assert.equal(evaluate(states.slice(0,20)).status,"insufficient-history");
});
