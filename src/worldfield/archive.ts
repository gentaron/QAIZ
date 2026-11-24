import type { Env } from "../types.ts";
import { kvGet, kvMget, kvPut, loadMeta } from "../storage.ts";
import { fetchWorldFeed } from "../integration.ts";
import { loadBoard } from "../physical/pipeline.ts";
import { buildState, stateDistance } from "./state.ts";
import type { State } from "./state.ts";

export const WORLD_FIELD_CRON = "35 0 * * *";
const DAY = 86_400_000;
const prefix = "worldfield:v1:";
const date = (t: number) => new Date(t).toISOString().slice(0,10);
const key = (t: number) => prefix + date(t);

export async function observe(env: Env): Promise<State> {
  const [meta, world, physical] = await Promise.all([
    loadMeta(env).catch(()=>null),
    fetchWorldFeed(env.UNDERCURRENT_INTELLIGENCE_URL),
    loadBoard(env).catch(()=>null),
  ]);
  return buildState(meta, world, physical, Date.now());
}

/** One actual observation per UTC day. No synthetic backfill or historical rewrite. */
export async function capture(env: Env, scheduledTime: number) {
  const now = Date.now();
  // Reject late replay of a scheduled run rather than treating today as yesterday.
  if (now < scheduledTime || now-scheduledTime > 30*60_000 || date(now)!==date(scheduledTime)) return;
  const k = key(scheduledTime);
  if (await kvGet<State>(env,k)) return;
  const state = await observe(env);
  if (date(Date.parse(state.observedAt)) !== date(scheduledTime)) return;
  // Scheduled job is single writer; this is not a distributed compare-and-swap.
  if (!(await kvGet<State>(env,k))) await kvPut(env,k,state);
}

export async function history(env: Env, end: string, days: number, now: number) {
  const t = Date.parse(end+"T00:00:00Z");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(end) || !Number.isFinite(t) || date(t)!==end || t>now) {
    throw new RangeError("invalid end date");
  }
  const n = Math.min(30,Math.max(1,Number.isFinite(days)?Math.floor(days):30));
  const keys = Array.from({length:n},(_,i)=>key(t-(n-1-i)*DAY));
  const values = await kvMget<State>(env,keys);
  const states = keys.flatMap(k=>values[k]?[values[k]]:[]);
  return {schema:"qaiz.worldfield-history/1", end, days:n, count:states.length,
    missingDates:keys.filter(k=>!values[k]).map(k=>k.slice(prefix.length)), states,
    note:"UTC日次・実際の初回観測のみ。欠損日は埋めません。研究用、未検証。",
    previousEnd:date(t-n*DAY)};
}

export async function current(env: Env) {
  const state = await observe(env);
  const yesterday = await kvGet<State>(env,key(Date.parse(state.observedAt)-DAY)).catch(()=>null);
  return { ...state, change: yesterday ? { comparedWith:yesterday.observedAt,...stateDistance(yesterday,state)}:null,
    prediction:{status:"not-validated", probability:null,
      target:"翌UTC日次観測の世界株200日線超え比率が上昇するか",
      reason:"実測履歴による時系列外部検証が完了するまで確率を公開しない"} };
}
