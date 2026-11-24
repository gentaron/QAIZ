"use strict";
const $=id=>document.getElementById(id);
const names={breadth200:"世界株200日線超え",upShare:"上昇銘柄比率",attention:"観測話題の相対スコア",trendSurge:"話題の正速度比率",physicalAnomaly:"物理系列の異常比率"};
const keys=Object.keys(names);
const fmt=x=>typeof x==="number"&&Number.isFinite(x)?(100*x).toFixed(1)+"%":"—";
function el(tag,text,cls){const x=document.createElement(tag);if(text!=null)x.textContent=String(text);if(cls)x.className=cls;return x;}
async function get(path){const r=await fetch(path);if(!r.ok)throw Error("HTTP "+r.status);return r.json();}
async function load(){
  $("refresh").disabled=true;$("status").textContent="読み込み中";
  try{
    const [s,h]=await Promise.all([get("/api/worldfield"),get("/api/worldfield/history?days=30")]);
    if(s.schema!=="qaiz.worldfield/1"||h.schema!=="qaiz.worldfield-history/1")throw Error("schema mismatch");
    $("cards").replaceChildren(...keys.map(k=>{
      const f=s.features[k], card=el("div",null,"metric");
      card.append(el("strong",names[k]),el("div",fmt(f.value),"value"));
      if(typeof f.value==="number"){const bar=el("progress");bar.max=1;bar.value=f.value;bar.setAttribute("aria-label",names[k]);card.append(bar);}
      card.append(el("p",f.reason,"small"),el("p","n="+f.n+" / 出所時刻 "+(f.sourceAt||"なし"),"small"));return card;
    }));
    $("sources").textContent="市場: "+s.sources.market+" / 世界: "+s.sources.world+" / 物理: "+s.sources.physical;
    $("distance").replaceChildren(...(s.change?.deltas||[]).map(x=>el("p",names[x.key]+": "+(x.points===null?"—":(x.points>0?"+":"")+x.points.toFixed(2)+" pt"))));
    if(!s.change)$("distance").textContent="前日の実観測がありません。";
    $("prediction").textContent=s.prediction.reason+"（"+s.prediction.status+"）";
    $("coverage").textContent=h.count+" / "+h.days+" 日。欠損日を補完しません。生のトレンド行も日ごとに保存しています。";
    $("history").replaceChildren(...h.states.slice().reverse().map(x=>{const row=el("tr");row.append(el("td",x.observedAt),...keys.map(k=>el("td",fmt(x.features[k].value))));return row;}));
    $("status").textContent="観測UTC "+s.observedAt;
  }catch(e){$("status").textContent="観測失敗: "+(e instanceof Error?e.message:String(e));}
  finally{$("refresh").disabled=false;}
}
$("refresh").addEventListener("click",load);void load();
