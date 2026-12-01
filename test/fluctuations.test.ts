import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { parseFluctuation, appendSample, dailySamples, FLUCTUATION_METRICS } from "../src/physical/fluctuations.ts";
import type { FluctuationSource } from "../src/physical/fluctuations.ts";
import { emptyIndex } from "../src/physical/store.ts";
import { groupSeries } from "../src/physical/pipeline.ts";
import { buildBoard } from "../src/physical/board.ts";
const fx=(name:string):unknown=>JSON.parse(fs.readFileSync(path.join(import.meta.dirname, "fixtures", "physical", name),"utf8"));
const at="2026-12-01T11:36:00Z";
test("real provider samples and units",()=>{
 const cases: [FluctuationSource,string,string,number][]=[
 ["neso-carbon","neso_carbon.json","neso.carbon.actual",79],
 ["neso-generation","neso_generation.json","neso.mix.wind",60.5],
 ["swpc-wind","swpc_wind.json","swpc.wind.speed",340],
 ["swpc-imf","swpc_imf.json","swpc.imf.bt",4],
 ["treasury-debt","treasury_debt.json","treasury.debt.total",40822875319521.59],
 ];
 for(const [source,file,id,value] of cases) assert.equal(parseFluctuation(source,fx(file),at).values[id],value);
});
test("null is not zero; absent fields and future timestamps fail",()=>{
 const body={data:[{from:"2026-12-01T06:00Z",to:"2026-12-01T06:30Z",intensity:{forecast:67,actual:null}}]};
 assert.equal(parseFluctuation("neso-carbon",body,at).values["neso.carbon.actual"],null);
 assert.throws(()=>parseFluctuation("neso-carbon",{data:[{...body.data[0],intensity:{forecast:67}}]},at));
 assert.throws(()=>parseFluctuation("swpc-wind",fx("swpc_wind.json"),"2026-12-01T10:00:00Z"));
 assert.throws(()=>parseFluctuation("swpc-wind",[{proton_speed:-1,time_tag:at}],at));
});
test("sample archive deduplicates and daily projection never replaces a prior day sample",()=>{
 const s=parseFluctuation("swpc-imf",fx("swpc_imf.json"),at);
 const old=appendSample([],s);
 assert.equal(appendSample(old,{...s,observedAt:"2026-12-01T12:00:00Z"}).length,1);
 assert.equal(appendSample(old,{...s,values:{...s.values,"swpc.imf.bt":5}}).length,2);
 const index=emptyIndex();
 assert.deepEqual(dailySamples(s,index).map(b=>b.id),["swpc.imf.bt"]);
 index.series["swpc.imf.bt"]={n:1,first:"2026-12-01",last:"2026-12-01",lastAt:at};
 assert.deepEqual(dailySamples(s,index),[]);
 assert.equal(groupSeries("fluctuations").ids.length,FLUCTUATION_METRICS.length);
});
test("new sources appear in the board without market exposures",()=>{
 const b=buildBoard({"swpc.wind.speed":[{d:"2026-12-01",v:340}]},[],{sectors:[],outlook:null},Date.parse(at));
 const item=b.items.find(x=>x.id==="swpc.wind.speed");
 assert.ok(item);
 assert.equal(item.exposure,null);
 assert.equal(item.anomaly.marketRelevance,"unverified");
});
