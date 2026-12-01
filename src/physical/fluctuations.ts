import { httpGet } from "../datasources/http.ts";
import { kvGetLarge, kvPutLarge } from "../storage.ts";
import type { Env } from "../types.ts";
import { SourceShapeError } from "./sources.ts";
import type { SeriesBatch } from "./sources.ts";
import type { PhysicalIndex } from "./store.ts";

export const FLUCTUATION_SOURCES = [
  { id: "neso-carbon", url: "https://api.carbonintensity.org.uk/intensity", ageHours: 48 },
  { id: "neso-generation", url: "https://api.carbonintensity.org.uk/generation", ageHours: 48 },
  { id: "swpc-wind", url: "https://services.swpc.noaa.gov/products/summary/solar-wind-speed.json", ageHours: 3 },
  { id: "swpc-imf", url: "https://services.swpc.noaa.gov/products/summary/solar-wind-mag-field.json", ageHours: 3 },
  { id: "treasury-debt", url: "https://api.fiscaldata.treasury.gov/services/api/fiscal_service/v2/accounting/od/debt_to_penny?sort=-record_date&page%5Bsize%5D=1", ageHours: 240 },
] as const;
export type FluctuationSource = typeof FLUCTUATION_SOURCES[number]["id"];
const FUELS = ["biomass","coal","imports","gas","nuclear","other","hydro","solar","wind"] as const;
export const FLUCTUATION_METRICS = [
  {id:"neso.carbon.actual",source:"neso-carbon",domain:"電力・エネルギー",title:"英国 電力炭素強度（実績推定）",unit:"gCO₂/kWh"},
  ...FUELS.map(f => ({id:"neso.mix."+f,source:"neso-generation",domain:"電力・エネルギー",title:"英国 電源構成 "+f,unit:"%"})),
  {id:"swpc.wind.speed",source:"swpc-wind",domain:"災害・自然リスク",title:"太陽風速度",unit:"km/s"},
  {id:"swpc.imf.bt",source:"swpc-imf",domain:"災害・自然リスク",title:"惑星間磁場強度 Bt",unit:"nT"},
  {id:"treasury.debt.total",source:"treasury-debt",domain:"財政・政府債務",title:"米国政府債務 総額",unit:"USD"},
  {id:"treasury.debt.public",source:"treasury-debt",domain:"財政・政府債務",title:"米国政府債務 民間等保有",unit:"USD"},
  {id:"treasury.debt.intra",source:"treasury-debt",domain:"財政・政府債務",title:"米国政府債務 政府内保有",unit:"USD"},
] as const;

export interface FluctuationSample {
  source: FluctuationSource;
  effectiveAt: string;
  observedAt: string;
  values: Record<string, number | null>;
}
export interface FluctuationArchive {
  schema: "qaiz.fluctuations/1";
  samples: Partial<Record<FluctuationSource, FluctuationSample[]>>;
  status: Partial<Record<FluctuationSource, { at: string; ok: boolean; note: string }>>;
}
const KEY = "physfluct:v1";
const MAX_SAMPLES = 64;
const obj = (x: unknown): Record<string, unknown> => {
  if (!x || typeof x !== "object" || Array.isArray(x)) throw new Error("expected object");
  return x as Record<string, unknown>;
};
function one(x: unknown): Record<string, unknown> {
  if (!Array.isArray(x) || x.length !== 1) throw new Error("expected one row");
  return obj(x[0]);
}
function num(x: unknown, min = 0, max = Infinity): number | null {
  if (x === null) return null;
  if (typeof x !== "number" || !Number.isFinite(x) || x < min || x > max) throw new Error("invalid number");
  return x;
}
function money(x: unknown): number | null {
  if (x === null) return null;
  if (typeof x !== "string" || !/^\d+(\.\d+)?$/.test(x)) throw new Error("invalid currency");
  return num(Number(x));
}
function instant(x: unknown): string {
  if (typeof x !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?Z$/.test(x) || !Number.isFinite(Date.parse(x))) throw new Error("invalid UTC timestamp");
  return new Date(x).toISOString();
}
export function parseFluctuation(source: FluctuationSource, body: unknown, observedAt: string): FluctuationSample {
  try {
    let effectiveAt: string;
    const values: Record<string, number | null> = {};
    switch (source) {
      case "neso-carbon": {
        const row = one(obj(body).data);
        effectiveAt = instant(row.from);
        if (Date.parse(instant(row.to)) - Date.parse(effectiveAt) !== 1800000) throw new Error("invalid interval");
        values["neso.carbon.actual"] = num(obj(row.intensity).actual);
        break;
      }
      case "neso-generation": {
        const row = obj(obj(body).data);
        effectiveAt = instant(row.from);
        if (Date.parse(instant(row.to)) - Date.parse(effectiveAt) !== 1800000 || !Array.isArray(row.generationmix)) throw new Error("invalid interval or mix");
        const seen = new Set<string>();
        for (const raw of row.generationmix) {
          const r = obj(raw);
          if (typeof r.fuel !== "string" || !(FUELS as readonly string[]).includes(r.fuel) || seen.has(r.fuel)) throw new Error("unknown or duplicate fuel");
          seen.add(r.fuel);
          values["neso.mix."+r.fuel] = num(r.perc,0,100);
        }
        if (seen.size !== FUELS.length) throw new Error("missing fuel");
        break;
      }
      case "swpc-wind": {
        const row = one(body);
        effectiveAt = instant(row.time_tag);
        values["swpc.wind.speed"] = num(row.proton_speed);
        break;
      }
      case "swpc-imf": {
        const row = one(body);
        effectiveAt = instant(row.time_tag);
        values["swpc.imf.bt"] = num(row.bt);
        // Signed Bz is retained in raw samples only: percentage-change ratios are inappropriate.
        values["swpc.imf.bz_gsm"] = num(row.bz_gsm,-Infinity);
        break;
      }
      case "treasury-debt": {
        const row = one(obj(body).data);
        if (typeof row.record_date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(row.record_date)) throw new Error("invalid record date");
        effectiveAt = instant(row.record_date+"T00:00Z");
        if (effectiveAt.slice(0,10) !== row.record_date) throw new Error("invalid record date");
        values["treasury.debt.total"] = money(row.tot_pub_debt_out_amt);
        values["treasury.debt.public"] = money(row.debt_held_public_amt);
        values["treasury.debt.intra"] = money(row.intragov_hold_amt);
        break;
      }
    }
    const observed = instant(observedAt);
    if (Date.parse(effectiveAt) > Date.parse(observed)) throw new Error("future observation");
    return {source,effectiveAt,observedAt:observed,values};
  } catch(e) {
    throw new SourceShapeError(source,e instanceof Error ? e.message : "invalid response");
  }
}

export function appendSample(old: FluctuationSample[], sample: FluctuationSample): FluctuationSample[] {
  const signature = (s: FluctuationSample) => JSON.stringify(Object.entries(s.values).sort(([a],[b])=>a.localeCompare(b)));
  if (old.some(s=>s.effectiveAt===sample.effectiveAt && signature(s)===signature(sample))) return old;
  return [...old,sample].slice(-MAX_SAMPLES);
}

export function dailySamples(sample: FluctuationSample, index: PhysicalIndex): SeriesBatch[] {
  const d = sample.effectiveAt.slice(0,10);
  return FLUCTUATION_METRICS.filter(m=>m.source===sample.source && (!index.series[m.id] || index.series[m.id].last < d))
    .map(m=>({id:m.id,points:[{d,v:sample.values[m.id] ?? null}]}));
}

export async function loadFluctuations(env: Env): Promise<FluctuationArchive> {
  return (await kvGetLarge<FluctuationArchive>(env,KEY)) ?? {schema:"qaiz.fluctuations/1",samples:{},status:{}};
}

export async function collectFluctuations(env: Env,index: PhysicalIndex): Promise<{batches:SeriesBatch[];note:string}> {
  const archive = await loadFluctuations(env);
  const batches: SeriesBatch[] = [];
  const notes: string[] = [];
  let successes = 0;
  // Five fixed, public endpoints; no retries, no new cron, no external credentials.
  for (const source of FLUCTUATION_SOURCES) {
    try {
      const response = await httpGet(source.url,{timeoutMs:8000});
      if (!response?.ok) throw new Error(response ? "HTTP "+response.status : "connection/timeout");
      const body: unknown = await response.json();
      const now = new Date().toISOString();
      const sample = parseFluctuation(source.id,body,now);
      if (Date.parse(now)-Date.parse(sample.effectiveAt)>source.ageHours*3600000) throw new Error("stale provider response");
      archive.samples[source.id] = appendSample(archive.samples[source.id] ?? [],sample);
      batches.push(...dailySamples(sample,index));
      archive.status[source.id]={at:now,ok:true,note:"observed "+sample.effectiveAt};
      notes.push(source.id+": ok");
      successes++;
    } catch(e) {
      const note = (e instanceof Error ? e.message : "unknown error").slice(0,120);
      archive.status[source.id]={at:new Date().toISOString(),ok:false,note};
      notes.push(source.id+": "+note);
    }
  }
  await kvPutLarge(env,KEY,archive);
  if (!successes) throw new Error(notes.join(" / "));
  return {batches,note:notes.join(" / ")};
}
