/** Offline, deterministic chronological validation. Never called by production ranking. */
import { KEYS } from "./state.ts";
import type { State } from "./state.ts";
const DAY = 86_400_000;
type Row = { at:number; resolvedAt:number; y:number; market:number[]; full:number[] };
function usable(s: State, k: typeof KEYS[number]) {
  const f=s.features[k], t=Date.parse(s.observedAt), a=Date.parse(f.sourceAt??"");
  const age=k==="attention"||k==="trendSurge"?9:30;
  return typeof f.value==="number" && Number.isFinite(f.value) && f.value>=0 && f.value<=1 &&
    Number.isFinite(a) && a<=t && t-a<=age*3_600_000 ? f.value:null;
}
function vector(values:(number|null)[]) {
  return [...values.map(x=>x===null?0:2*x-1),...values.map(x=>x===null?0:1)];
}
export function makeRows(input:State[]):Row[] {
  const sorted=input.filter(s=>Number.isFinite(Date.parse(s.observedAt))).slice()
    .sort((a,b)=>Date.parse(a.observedAt)-Date.parse(b.observedAt));
  const seen=new Set<string>();
  const states=sorted.filter(s=>{const d=new Date(s.observedAt).toISOString().slice(0,10);if(seen.has(d))return false;seen.add(d);return true;});
  const rows:Row[]=[];
  for(let i=0;i+1<states.length;i++){
    const a=states[i],b=states[i+1],at=Date.parse(a.observedAt),resolvedAt=Date.parse(b.observedAt);
    if(Math.abs(resolvedAt-at-DAY)>45*60_000)continue;
    const x=usable(a,"breadth200"),y=usable(b,"breadth200");
    if(x===null||y===null || Date.parse(b.features.breadth200.sourceAt!)<=Date.parse(a.features.breadth200.sourceAt!))continue;
    const v=KEYS.map(k=>usable(a,k)), market=vector(v.slice(0,2)), full=vector(v);
    // Explicit second/third-order interactions on centered, bounded observations.
    const z=(i:number)=>v[i]===null?0:2*v[i]!-1;
    full.push(z(1)*z(2),z(1)*z(4),z(2)*z(4),z(1)*z(2)*z(4));
    rows.push({at,resolvedAt,y:Number(y>x),market,full});
  }
  return rows;
}
const sigmoid=(x:number)=>1/(1+Math.exp(-Math.max(-35,Math.min(35,x))));
const dot=(a:number[],b:number[])=>a.reduce((s,x,i)=>s+x*b[i],0);
function fit(rows:Row[],kind:"market"|"full"){
  const p=rows[0][kind].length+1, w=Array<number>(p).fill(0);
  for(let iter=0;iter<160;iter++){
    const g=Array<number>(p).fill(0);
    for(const r of rows){const x=[1,...r[kind]],e=sigmoid(dot(w,x))-r.y;
      for(let j=0;j<p;j++)g[j]+=e*x[j];}
    for(let j=0;j<p;j++)w[j]-=0.15*(g[j]/rows.length+(j===0?0:0.1*w[j]));
  }
  return (r:Row)=>sigmoid(dot(w,[1,...r[kind]]));
}
type Prediction={p:number;y:number};
function metrics(xs:Prediction[]){
  const n=xs.length;
  if(!n)return null;
  const clip=(p:number)=>Math.max(1e-9,Math.min(1-1e-9,p));
  const bins=Array.from({length:5},(_,i)=>{
    const a=xs.filter(x=>Math.min(4,Math.floor(x.p*5))===i);
    return {bin:i,n:a.length,p:a.length?a.reduce((s,x)=>s+x.p,0)/a.length:null,
      observed:a.length?a.reduce((s,x)=>s+x.y,0)/a.length:null};
  });
  return {n,brier:xs.reduce((s,x)=>s+(x.p-x.y)**2,0)/n,
    logLoss:-xs.reduce((s,x)=>s+x.y*Math.log(clip(x.p))+(1-x.y)*Math.log(1-clip(x.p)),0)/n,bins};
}
export function evaluate(input:State[]){
  const rows=makeRows(input);
  const base:Prediction[]=[],market:Prediction[]=[],full:Prediction[]=[];
  // Expanding walk-forward: a training label must resolve strictly before test origin.
  for(const r of rows){
    const train=rows.filter(t=>t.resolvedAt<r.at);
    if(train.length<60)continue;
    const positive=train.reduce((s,x)=>s+x.y,0);
    if(positive<10||train.length-positive<10)continue;
    base.push({p:(positive+1)/(train.length+2),y:r.y});
    market.push({p:fit(train,"market")(r),y:r.y});
    full.push({p:fit(train,"full")(r),y:r.y});
  }
  const b=metrics(base),m=metrics(market),f=metrics(full);
  const improvement=!!b&&!!m&&!!f&&f.brier<b.brier&&f.brier<m.brier&&f.logLoss<b.logLoss&&f.logLoss<m.logLoss;
  return {schema:"qaiz.worldfield-research/1",target:"next-day global breadth200 strictly increases",
    labeledRows:rows.length,testRows:full.length, baseline:b,marketOnly:m,worldInteractions:f,
    status:full.length<30?"insufficient-history":improvement?"candidate-needs-independent-validation":"no-incremental-evidence",
    deploymentApproved:false,
    note:"固定ハイパーパラメータ。暦日・解決時刻で前方検証。相互作用追加の予測力は独立期間・コスト・頑健性検証が必要。株価の確率ではない。"};
}
