import type { DailyPoint } from "./sources.ts";

/**
 * 日次の観測系列 → 「いつもと比べてどうか」の記述。
 *
 * 生の水準は比べられない (スエズの 43 隻とホルムズの 43 隻は意味が違う) し、
 * 多くの系列に曜日・季節の癖がある。そこで 3 つの見方を別々に出す。混ぜて 1 つの
 * 点数にはしない — どれが何を言っているか分からなくなるため。
 *
 *   level7   … 直近 7 日の平均 (曜日の癖を均す)
 *   vsPrev28 … その直前 28 日の平均に対する変化率 (短期の変化。季節性は残る)
 *   yoy      … 前年の同じ 7 日間に対する変化率 (季節性を除いた変化。1 年ぶんの履歴が要る)
 *   zTrail   … 過去 1 年の「7 日平均」の分布の中での位置 (頑健 Z。季節性は除いていない)
 *
 * 欠測の扱い:
 *   欠測日は平均から除く (0 として数えない)。窓の中の有効日が足りなければ、その値は null。
 *   「データが無い」を「活動が無い」と読まないための、ここでの唯一の規則。
 */

export interface SeriesFeature {
  /** 最後に値のある日 */
  lastDate: string | null;
  /** 今日から数えて何日前の観測か (データ源の公開の遅れ + こちらの取得間隔) */
  lagDays: number | null;
  level7: number | null;
  /** level7 に使えた日数 */
  days7: number;
  vsPrev28: number | null;
  yoy: number | null;
  zTrail: number | null;
  /** 履歴の長さ (値のある日数) */
  history: number;
}

const DAY = 86_400_000;
const ms = (d: string) => Date.parse(`${d}T00:00:00Z`);
const iso = (t: number) => new Date(t).toISOString().slice(0, 10);

function meanOf(xs: number[]): number | null {
  return xs.length > 0 ? xs.reduce((a, b) => a + b, 0) / xs.length : null;
}

function medianOf(xs: number[]): number | null {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/** [from, to] (両端含む) の有効値 */
function windowValues(map: Map<string, number>, toMs: number, days: number): number[] {
  const out: number[] = [];
  for (let k = 0; k < days; k++) {
    const v = map.get(iso(toMs - k * DAY));
    if (v !== undefined) out.push(v);
  }
  return out;
}

/** 窓の平均。有効日が minDays に届かなければ null */
function windowMean(map: Map<string, number>, toMs: number, days: number, minDays: number): number | null {
  const xs = windowValues(map, toMs, days);
  return xs.length >= minDays ? meanOf(xs) : null;
}

export function describeSeries(points: DailyPoint[], nowMs: number): SeriesFeature {
  const map = new Map<string, number>();
  for (const p of points) if (p.v !== null && Number.isFinite(p.v)) map.set(p.d, p.v);
  const dates = [...map.keys()].sort();
  const empty: SeriesFeature = {
    lastDate: null, lagDays: null, level7: null, days7: 0, vsPrev28: null, yoy: null, zTrail: null, history: 0,
  };
  if (dates.length === 0) return empty;

  const lastDate = dates[dates.length - 1];
  const end = ms(lastDate);
  const days7 = windowValues(map, end, 7).length;
  const level7 = windowMean(map, end, 7, 5);

  const prev28 = windowMean(map, end - 7 * DAY, 28, 20);
  const vsPrev28 = level7 !== null && prev28 !== null && Math.abs(prev28) > 1e-12 ? level7 / prev28 - 1 : null;

  // 前年同期: 364 日前 (= 52 週前。曜日を揃える) の 7 日間
  const lastYear = windowMean(map, end - 364 * DAY, 7, 5);
  const yoy = level7 !== null && lastYear !== null && Math.abs(lastYear) > 1e-12 ? level7 / lastYear - 1 : null;

  // 過去 1 年の 7 日平均の分布 (7 日刻みで重ならないように取る)
  let zTrail: number | null = null;
  if (level7 !== null) {
    const hist: number[] = [];
    for (let k = 1; k <= 52; k++) {
      const m = windowMean(map, end - k * 7 * DAY, 7, 5);
      if (m !== null) hist.push(m);
    }
    // ほぼ 1 年ぶんの分布が無いと、季節の山谷を「異常」と読んでしまう。履歴が足りない間は出さない
    if (hist.length >= 40) {
      const med = medianOf(hist)!;
      const mad = medianOf(hist.map((x) => Math.abs(x - med)))!;
      // MAD が 0 (ほぼ一定の系列) では Z を定義しない。0 で割って巨大な値を出さない
      if (mad > 1e-12) zTrail = (level7 - med) / (1.4826 * mad);
    }
  }

  return {
    lastDate,
    lagDays: Math.max(0, Math.floor((nowMs - end) / DAY)),
    level7,
    days7,
    vsPrev28,
    yoy,
    zTrail,
    history: dates.length,
  };
}

/**
 * 複数の系列を日ごとに合計する。**その日に全系列の値が揃っているときだけ** 合計を作る。
 * 1 本でも欠けた日を「揃っている分だけ」で足すと、欠測が活動の減少に見える。
 */
export function sumSeries(all: DailyPoint[][]): DailyPoint[] {
  if (all.length === 0) return [];
  const maps = all.map((pts) => {
    const m = new Map<string, number>();
    for (const p of pts) if (p.v !== null) m.set(p.d, p.v);
    return m;
  });
  const out: DailyPoint[] = [];
  for (const d of [...maps[0].keys()].sort()) {
    let total = 0;
    let ok = true;
    for (const m of maps) {
      const v = m.get(d);
      if (v === undefined) {
        ok = false;
        break;
      }
      total += v;
    }
    if (ok) out.push({ d, v: total });
  }
  return out;
}

/** 2 系列の比 a/b (両方に値があり、b > 0 の日だけ) */
export function ratioSeries(a: DailyPoint[], b: DailyPoint[]): DailyPoint[] {
  const mb = new Map<string, number>();
  for (const p of b) if (p.v !== null) mb.set(p.d, p.v);
  const out: DailyPoint[] = [];
  for (const p of a) {
    const den = mb.get(p.d);
    if (p.v !== null && den !== undefined && den > 1e-9) out.push({ d: p.d, v: p.v / den });
  }
  return out;
}
