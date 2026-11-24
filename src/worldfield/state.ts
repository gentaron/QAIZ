/**
 * World Field — 市場・公開トレンド・物理系列の「集団の観測代理変数」を 1 日 1 回残す。
 *
 * ## なぜ Worker が日次で残すのか (再構成できないものだけ)
 *
 *   breadth200 / upShare … 今のユニバース (1,365 銘柄) を過去に当てはめると生存者バイアスになる
 *                          (R002 が「参加の幅」を検証から外したのと同じ理由)。ライブで見た値だけが PIT
 *   attention / trendSurge … UNDERCURRENT の抽出トレンド。過去の時点の一覧はどこからも取り直せない
 *   physicalAnomaly       … 物理系列そのものは物理層が保存しているが、「その時点で使えた系列と基準」の
 *                          組み合わせは残しておかないと再現できない
 *
 * 集計値 (5 本) だけでなく、トレンドは行ごと (trends) 残す。集計は情報を捨てる。
 * 半年後に別の特徴量を思いついたとき、生の行が無ければまた半年待つことになる。
 *
 * ## これは何ではないか
 *
 * 量子場でも内心の推定でもない。個人を推定しない。予測もしない (検証は lab の R003)。
 * 見通し (13 本の柱) やファクター合成には入れない (CLAUDE.md: 物理層を見通しに混ぜない)。
 */
import type { Snapshot } from "../types.ts";
import type { FederatedTrend, WorldFeed } from "../integration.ts";
import type { PhysicalBoard } from "../physical/board.ts";

type Meta = Omit<Snapshot, "records" | "outlook">;
export const SCHEMA = "qaiz.worldfield/1";
export const KEYS = ["breadth200", "upShare", "attention", "trendSurge", "physicalAnomaly"] as const;
export type Key = typeof KEYS[number];
export type Feature = { value: number | null; n: number; sourceAt: string | null; reason: string };
/** 後から取り直せないので行ごと残すトレンド。evidence の URL などは持たない (容量と個人情報) */
export type ArchivedTrend = Pick<FederatedTrend,
  "id" | "term" | "language" | "category" | "trendScore" | "velocity" | "sourceCount" | "status" | "firstSeenAt" | "availableAt">;
export type State = {
  schema: typeof SCHEMA;
  observedAt: string;
  features: Record<Key, Feature>;
  sources: { market: string; world: string; physical: string };
  /** UNDERCURRENT 側の生成時刻。features.attention.sourceAt と同じ */
  worldGeneratedAt: string | null;
  trends: ArchivedTrend[];
  interpretation: string;
};
const HOUR = 3_600_000;
/** 1 日分の記録に残すトレンドの上限 (integration.ts も 50 で切っている) */
export const MAX_TRENDS = 50;
const unit = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x) && x >= 0 && x <= 1;
const validTime = (s: string | null | undefined, now: number, maxAge: number) =>
  !!s && Number.isFinite(Date.parse(s)) && Date.parse(s) <= now && now - Date.parse(s) <= maxAge;
function feature(value: number | null, n: number, sourceAt: string | null, reason: string): Feature {
  return { value: unit(value) ? value : null, n, sourceAt, reason };
}
function unique<T extends { id: string }>(rows: T[]): T[] {
  const seen = new Set<string>();
  return rows.filter((r) => { if (seen.has(r.id)) return false; seen.add(r.id); return true; });
}

export function buildState(meta: Meta | null, world: WorldFeed, physical: PhysicalBoard | null, now: number): State {
  const ma = meta?.generatedAt ?? null, wa = world.generatedAt, pa = physical?.generatedAt ?? null;
  const m = validTime(ma, now, 30 * HOUR);
  const w = world.status === "ok" && validTime(wa, now, 9 * HOUR);
  const p = validTime(pa, now, 30 * HOUR);
  // 地域の行は世界の行と重複するので、世界の行だけを使う
  const b = m ? meta?.breadth.find((x) => /^(global|世界|グローバル)$/i.test(x.scope)) : undefined;
  const validBreadth = b && b.evaluated200 >= 30 && b.count > 0 && b.evaluated200 / b.count >= 0.6;
  const n = b ? b.advancers + b.decliners : 0;
  // 観測時刻より後に「使えるようになった」行は、この時点では見えていなかった
  const trends = w ? unique(world.trends.filter((t) => validTime(t.availableAt, now, 9 * HOUR))) : [];
  const scores = trends.flatMap((t) => unit(t.trendScore === null ? null : t.trendScore / 100) ? [t.trendScore! / 100] : []);
  const velocities = trends.flatMap((t) => typeof t.velocity === "number" && Number.isFinite(t.velocity) ? [t.velocity] : []);
  const items = p ? unique(physical!.items).filter((x) => x.anomaly.statistical.baseline === "ok" &&
    Number.isFinite(x.anomaly.statistical.histZ) && x.anomaly.reliability.validDays7 >= 4 &&
    x.anomaly.reliability.lagDays !== null && x.anomaly.reliability.lagDays >= 0 &&
    x.anomaly.reliability.lagDays <= 7) : [];
  const f = {
    breadth200: feature(validBreadth && b.pctAbove200dma !== null ? b.pctAbove200dma / 100 : null,
      b?.evaluated200 ?? 0, ma, "世界株200日線超え比率・銘柄ごとに引けの時刻が違う日次バー"),
    upShare: feature(b && n >= 30 && n / b.count >= 0.6 ? b.advancers / n : null, n, ma,
      "騰落のある世界株の上昇割合・横ばい除外"),
    attention: feature(scores.length >= 5 ? scores.reduce((a, x) => a + x, 0) / scores.length : null, scores.length, wa,
      "UNDERCURRENT抽出トレンドの相対スコア平均・世論や感情ではない"),
    trendSurge: feature(velocities.length >= 5 ? velocities.filter((x) => x > 0).length / velocities.length : null,
      velocities.length, wa, "観測された話題のうち速度が正のものの割合"),
    physicalAnomaly: feature(items.length >= 5 ? items.filter((x) => Math.abs(x.anomaly.statistical.histZ!) >= 3).length / items.length : null,
      items.length, pa, "基準のある物理系列のうち|z|>=3の割合・同じ経済露出の系列が重複する"),
  };
  return {
    schema: SCHEMA, observedAt: new Date(now).toISOString(), features: f,
    sources: {
      market: m ? "fresh-snapshot" : "missing-or-stale",
      world: w ? "available" : world.status === "ok" ? "invalid-clock" : world.status,
      physical: p ? "fresh-snapshot" : "missing-or-stale",
    },
    worldGeneratedAt: w ? wa : null,
    trends: trends.slice(0, MAX_TRENDS).map((t) => ({
      id: t.id, term: t.term, language: t.language, category: t.category, trendScore: t.trendScore,
      velocity: t.velocity, sourceCount: t.sourceCount, status: t.status, firstSeenAt: t.firstSeenAt,
      availableAt: t.availableAt,
    })),
    interpretation: "集団行動の観測代理変数。内心・因果・予測を表さない。予測力の検証は lab の R003。",
  };
}

/**
 * 前回の観測との差 (比率のポイント差)。単位がそろっているので、そのまま引けば足りる。
 * 片方でも欠けていれば null。足し合わせた「総合距離」は作らない (意味の違う比率を混ぜない)。
 */
export function stateChange(a: State, b: State) {
  return {
    comparedWith: a.observedAt,
    deltas: KEYS.map((key) => {
      const x = a.features[key].value, y = b.features[key].value;
      return { key, points: unit(x) && unit(y) ? Math.round((y - x) * 10000) / 100 : null };
    }),
    note: "比率の前回差 (ポイント)。各軸は独立。合算しない。",
  };
}
