/**
 * QAIZ world field: classical statistical model, not quantum gravity.
 * All observations are aggregate public proxies; no individual inference.
 */
import type { Snapshot } from "../types.ts";
import type { WorldFeed } from "../integration.ts";
import type { PhysicalBoard } from "../physical/board.ts";

type Meta = Omit<Snapshot, "records" | "outlook">;
export const SCHEMA = "qaiz.worldfield/1";
export const KEYS = ["breadth200", "upShare", "attention", "trendSurge", "physicalAnomaly"] as const;
export type Key = typeof KEYS[number];
export type Feature = { value: number | null; n: number; sourceAt: string | null; reason: string };
export type State = { schema: typeof SCHEMA; observedAt: string; features: Record<Key, Feature>;
  sources: { market: string; world: string; physical: string }; interpretation: string };
const HOUR = 3_600_000;
const unit = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x) && x >= 0 && x <= 1;
const validTime = (s: string | null | undefined, now: number, maxAge: number) =>
  !!s && Number.isFinite(Date.parse(s)) && Date.parse(s) <= now && now - Date.parse(s) <= maxAge;
function feature(value: number | null, n: number, sourceAt: string | null, reason: string): Feature {
  return { value: unit(value) ? value : null, n, sourceAt, reason };
}
function unique<T extends {id: string}>(rows: T[]): T[] {
  const seen = new Set<string>();
  return rows.filter(r => { if (seen.has(r.id)) return false; seen.add(r.id); return true; });
}
export function buildState(meta: Meta | null, world: WorldFeed, physical: PhysicalBoard | null, now: number): State {
  const ma = meta?.generatedAt ?? null, wa = world.generatedAt, pa = physical?.generatedAt ?? null;
  const m = validTime(ma, now, 30 * HOUR);
  const w = world.status === "ok" && validTime(wa, now, 9 * HOUR);
  const p = validTime(pa, now, 30 * HOUR);
  // Global breadth only: regional rows overlap with global row.
  const b = m ? meta?.breadth.find(x => /^(global|世界|グローバル)$/i.test(x.scope)) : undefined;
  const validBreadth = b && b.evaluated200 >= 30 && b.count > 0 && b.evaluated200 / b.count >= 0.6;
  const n = b ? b.advancers + b.decliners : 0;
  const trends = w ? unique(world.trends.filter(t => validTime(t.availableAt, now, 9 * HOUR))) : [];
  const scores = trends.flatMap(t => unit(t.trendScore === null ? null : t.trendScore / 100) ? [t.trendScore! / 100] : []);
  const velocities = trends.flatMap(t => typeof t.velocity === "number" && Number.isFinite(t.velocity) ? [t.velocity] : []);
  const items = p ? unique(physical!.items).filter(x => x.anomaly.statistical.baseline === "ok" &&
    Number.isFinite(x.anomaly.statistical.histZ) && x.anomaly.reliability.validDays7 >= 4 &&
    x.anomaly.reliability.lagDays !== null && x.anomaly.reliability.lagDays >= 0 &&
    x.anomaly.reliability.lagDays <= 7) : [];
  const f = {
    breadth200: feature(validBreadth && b.pctAbove200dma !== null ? b.pctAbove200dma / 100 : null,
      b?.evaluated200 ?? 0, ma, "世界株200日線超え比率・非同期日次バー"),
    upShare: feature(b && n >= 30 && n / b.count >= 0.6 ? b.advancers / n : null, n, ma,
      "騰落のある世界株の上昇割合・横ばい除外"),
    attention: feature(scores.length >= 5 ? scores.reduce((a,x)=>a+x,0)/scores.length : null, scores.length, wa,
      "UNDERCURRENT抽出トレンドの相対スコア平均・世論や感情ではない"),
    trendSurge: feature(velocities.length >= 5 ? velocities.filter(x=>x>0).length/velocities.length : null,
      velocities.length, wa, "観測された話題の正の速度の割合"),
    physicalAnomaly: feature(items.length >= 5 ? items.filter(x=>Math.abs(x.anomaly.statistical.histZ!)>=3).length/items.length : null,
      items.length, pa, "基準のある物理系列の絶対z>=3割合・重複経済露出あり"),
  };
  return { schema: SCHEMA, observedAt: new Date(now).toISOString(), features: f,
    sources: {market: m?"fresh-snapshot":"missing-or-stale", world: w?"available":world.status==="ok"?"invalid-clock":world.status,
      physical:p?"fresh-snapshot":"missing-or-stale"},
    interpretation:"集団行動の観測代理変数。人間の内心、因果関係、実際の量子状態を表さない。予測は未検証。" };
}
/** Fisher–Rao distance on a Bernoulli simplex. Units: radians, range [0,pi]. */
export function fisherRao(a: number, b: number): number {
  if (!unit(a) || !unit(b)) throw new RangeError("probability outside [0,1]");
  return 2 * Math.abs(Math.asin(Math.sqrt(a)) - Math.asin(Math.sqrt(b)));
}
export function stateDistance(a: State, b: State) {
  // Only actual binary proportions qualify for this metric; attention is a score.
  const keys = ["breadth200","upShare"] as const;
  const axes = keys.map(key => {
    const x = a.features[key], y = b.features[key];
    return {key, radians: unit(x.value) && unit(y.value) ? fisherRao(x.value,y.value) : null};
  });
  return {axes, note:"比率ごとの記述的Fisher–Rao距離。標本重複を無視した全世界距離は定義しない。"};
}
