import baselines from "../../configs/physical_baselines.json" with { type: "json" };
import type { DailyPoint } from "./sources.ts";

/**
 * 歴史的な正常水準との比較。
 *
 * 手元の履歴 (約 430 日) だけで「いつもと比べてどうか」を測ると、すでに崩れた状態を
 * 正常として扱ってしまう。通航量が 1 年以上前に半減したまま戻っていない海峡は、
 * 前年同期比でも直近 1 年の分布でも「変化なし」になる。
 *
 * そこで、公開元の全履歴 (2019 年〜) から作った季節ごとの基準
 * (configs/physical_baselines.json。lab/qaiz_lab/physical_baseline.py が生成) と比べる。
 *
 *   ratio … 直近 7 日平均 ÷ その週の基準の中央値 − 1
 *   z     … 基準のばらつき (年をまたいだ MAD) で測った位置。頑健 Z
 *
 * 基準が無い系列・年数が足りない週は **「正常」とせず「基準不足」** とする。
 * 比べる基準が無いことと、変化が無いことは別。
 *
 * 週の数え方は lab 側と同じ式: 週 = (その年の通日 − 1) // 7。
 */

interface BaselineFile {
  period: { first_year: number; last_year: number };
  use_after: string;
  throughput_share: Record<string, number>;
  series: Record<string, { years: [number, number] | null; weeks: ([number, number, number] | null)[] }>;
}

const FILE = baselines as unknown as BaselineFile;

export const BASELINE_PERIOD = FILE.period;
/** この日より後の観測だけを、基準と比べてよい (基準を作った期間の中の日は比べない) */
export const BASELINE_USE_AFTER = FILE.use_after;

export function weekIndex(date: string): number {
  const t = Date.parse(`${date}T00:00:00Z`);
  const jan1 = Date.UTC(new Date(t).getUTCFullYear(), 0, 1);
  return Math.floor((t - jan1) / 86_400_000 / 7);
}

export interface HistoricalComparison {
  /** その週の正常水準 (基準期間の各年の週平均の中央値) */
  median: number;
  /** 基準期間の年をまたいだばらつき (MAD) */
  mad: number;
  /** 基準に使えた年数 */
  years: number;
  /** 正常水準からの乖離率 */
  ratio: number;
  /** 基準のばらつきで測った位置。MAD が 0 なら null */
  z: number | null;
}

export type BaselineStatus = "ok" | "insufficient";

/** 基準が無い・足りない・基準期間内の日付なら null (= 基準不足) */
export function compareToBaseline(
  seriesId: string,
  level: number | null,
  lastDate: string | null,
  file: BaselineFile = FILE
): HistoricalComparison | null {
  if (level === null || lastDate === null) return null;
  if (lastDate < file.use_after) return null;
  const s = file.series[seriesId];
  if (!s) return null;
  // 7 日窓の中日の週で比べる
  const mid = new Date(Date.parse(`${lastDate}T00:00:00Z`) - 3 * 86_400_000).toISOString().slice(0, 10);
  const w = s.weeks[Math.min(52, Math.max(0, weekIndex(mid)))];
  if (!w) return null;
  const [median, mad, years] = w;
  if (!(Math.abs(median) > 1e-12)) return null;
  return {
    median,
    mad,
    years,
    ratio: level / median - 1,
    z: mad > 1e-12 ? (level - median) / (1.4826 * mad) : null,
  };
}

/** 海峡の「物流上の大きさ」(基準期間の積載能力が 28 か所の合計に占める割合)。無ければ null */
export function throughputShare(prefix: string): number | null {
  const v = FILE.throughput_share[prefix];
  return typeof v === "number" ? v : null;
}

export interface LevelShift {
  /** 水準が変わったとみられる週の初日 */
  since: string;
  /** その前後の、正常水準からの乖離率 (中央値) */
  before: number;
  after: number;
  /** 段差の大きさ ÷ 段差を除いたばらつき */
  score: number;
}

const medianOf = (xs: number[]): number => {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

/**
 * 水準の段差 (構造変化) を探す。
 *
 * 各週の「正常水準からの乖離率」の列を 2 つに分け、前後の中央値の差が最大になる分け目を取る。
 * 季節性は基準で割ってあるので、ここで拾うのは季節の山谷ではなく水準そのものの移動。
 *
 * 「直近 1 か月の変化」では見えないもの — 半年前に水準が落ちてそのまま、という状態 — を
 * 見つけるための検査。前後とも 8 週以上あり、段差がばらつきの 4 倍以上・15% 以上のときだけ返す。
 */
export function detectLevelShift(
  seriesId: string,
  points: DailyPoint[],
  file: BaselineFile = FILE
): LevelShift | null {
  const s = file.series[seriesId];
  if (!s) return null;
  // 週ごと (暦年 + 週番号) にまとめる
  const weeks = new Map<string, { first: string; vals: number[] }>();
  for (const p of points) {
    if (p.v === null || p.d < file.use_after) continue;
    const key = `${p.d.slice(0, 4)}-${weekIndex(p.d)}`;
    const w = weeks.get(key) ?? { first: p.d, vals: [] };
    if (p.d < w.first) w.first = p.d;
    w.vals.push(p.v);
    weeks.set(key, w);
  }
  const rows: { first: string; dev: number }[] = [];
  for (const [key, w] of weeks) {
    if (w.vals.length < 5) continue;
    const base = s.weeks[Math.min(52, Number(key.split("-")[1]))];
    if (!base || !(Math.abs(base[0]) > 1e-12)) continue;
    rows.push({ first: w.first, dev: w.vals.reduce((a, b) => a + b, 0) / w.vals.length / base[0] - 1 });
  }
  rows.sort((a, b) => a.first.localeCompare(b.first));
  const MIN = 8;
  if (rows.length < MIN * 2) return null;

  // 分け目は「前後それぞれの中央値からのずれの合計」が最小になる位置。
  // 段差の大きさ ÷ ばらつきを最大にする位置で選ぶと、中央値も MAD も数点の混入に鈍いので、
  // 本当の段差の数週前でも同点になり、時期が早めにずれる。
  let best: LevelShift | null = null;
  let bestCost = Infinity;
  for (let k = MIN; k <= rows.length - MIN; k++) {
    const before = rows.slice(0, k).map((r) => r.dev);
    const after = rows.slice(k).map((r) => r.dev);
    const mb = medianOf(before);
    const ma = medianOf(after);
    const resid = [...before.map((x) => Math.abs(x - mb)), ...after.map((x) => Math.abs(x - ma))];
    const cost = resid.reduce((x, y) => x + y, 0);
    if (cost >= bestCost) continue;
    bestCost = cost;
    const spread = 1.4826 * medianOf(resid);
    best = {
      since: rows[k].first,
      before: mb,
      after: ma,
      score: spread > 1e-9 ? Math.abs(ma - mb) / spread : Infinity,
    };
  }
  if (!best || best.score < 4 || Math.abs(best.after - best.before) < 0.15) return null;
  return {
    since: best.since,
    before: Math.round(best.before * 1e4) / 1e4,
    after: Math.round(best.after * 1e4) / 1e4,
    score: Number.isFinite(best.score) ? Math.round(best.score * 10) / 10 : 999,
  };
}
