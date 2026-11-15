/**
 * 低精度の天体位置 (外部データ不要・無料・決定論的)。
 *
 *   太陽: Meeus『Astronomical Algorithms』25 章の低精度式 (誤差 0.01° 程度)
 *   月  : 同 47 章の主要 24 項 (誤差 0.02° 程度)
 *   惑星: JPL "Keplerian Elements for Approximate Positions of the Major Planets"
 *         (Standish, 表 1: 1800–2050 年で有効)。地心黄経の誤差は数分角
 *
 * 精度の目安はテスト (test/almanac.test.ts) で既知の天文現象と突き合わせて確認している。
 * 占星術の表示に使う「何座にあるか」「逆行しているか」には十分だが、
 * 天文計算として厳密なものではない。2050 年以降は惑星要素の有効範囲外。
 */

const RAD = Math.PI / 180;
export const norm360 = (x: number) => ((x % 360) + 360) % 360;
const sin = (d: number) => Math.sin(d * RAD);
const cos = (d: number) => Math.cos(d * RAD);

export const julianDay = (ms: number) => ms / 86400000 + 2440587.5;
export const fromJulianDay = (jd: number) => (jd - 2440587.5) * 86400000;
const centuries = (ms: number) => (julianDay(ms) - 2451545.0) / 36525;

/** 太陽の視黄経 (その日の春分点基準) */
export function sunLongitude(ms: number): number {
  const T = centuries(ms);
  const L0 = 280.46646 + 36000.76983 * T + 0.0003032 * T * T;
  const M = 357.52911 + 35999.05029 * T - 0.0001537 * T * T;
  const C =
    (1.914602 - 0.004817 * T - 0.000014 * T * T) * sin(M) +
    (0.019993 - 0.000101 * T) * sin(2 * M) +
    0.000289 * sin(3 * M);
  const omega = 125.04 - 1934.136 * T;
  return norm360(L0 + C - 0.00569 - 0.00478 * sin(omega));
}

/* 月の黄経の周期項: [D, M, M', F の係数, 振幅 (1e-6 度)] */
const MOON_TERMS: [number, number, number, number, number][] = [
  [0, 0, 1, 0, 6288774], [2, 0, -1, 0, 1274027], [2, 0, 0, 0, 658314], [0, 0, 2, 0, 213618],
  [0, 1, 0, 0, -185116], [0, 0, 0, 2, -114332], [2, 0, -2, 0, 58793], [2, -1, -1, 0, 57066],
  [2, 0, 1, 0, 53322], [2, -1, 0, 0, 45758], [0, 1, -1, 0, -40923], [1, 0, 0, 0, -34720],
  [0, 1, 1, 0, -30383], [2, 0, 0, -2, 15327], [0, 0, 1, 2, -12528], [0, 0, 1, -2, 10980],
  [4, 0, -1, 0, 10675], [0, 0, 3, 0, 10034], [4, 0, -2, 0, 8548], [2, 1, -1, 0, -7888],
  [2, 1, 0, 0, -6766], [1, 0, -1, 0, -5163], [1, 1, 0, 0, 4987], [2, -1, 1, 0, 4036],
];

/** 月の地心黄経 */
export function moonLongitude(ms: number): number {
  const T = centuries(ms);
  const Lp = 218.3164477 + 481267.88123421 * T;
  const D = 297.8501921 + 445267.1114034 * T;
  const M = 357.5291092 + 35999.0502909 * T;
  const Mp = 134.9633964 + 477198.8675055 * T;
  const F = 93.272095 + 483202.0175233 * T;
  const E = 1 - 0.002516 * T - 0.0000074 * T * T;
  let sum = 0;
  for (const [d, m, mp, f, a] of MOON_TERMS) {
    const e = Math.abs(m) === 1 ? E : Math.abs(m) === 2 ? E * E : 1;
    sum += a * e * sin(d * D + m * M + mp * Mp + f * F);
  }
  return norm360(Lp + sum / 1e6);
}

/** 月と太陽の離角 (0 = 新月, 180 = 満月) */
export const elongation = (ms: number) => norm360(moonLongitude(ms) - sunLongitude(ms));

/** 離角が target になる時刻を、from の後 (dir=1) か前 (dir=-1) で最初のものを探す */
export function findMoonPhase(from: number, target: number, dir: 1 | -1 = 1): number {
  const rate = 12.190749; // 度/日 (朔望月 29.53 日で 360 度)
  let delta = norm360(target - elongation(from));
  if (dir < 0) delta -= 360;
  let t = from + (delta / rate) * 86400000;
  for (let i = 0; i < 8; i++) {
    let err = norm360(target - elongation(t));
    if (err > 180) err -= 360;
    t += (err / rate) * 86400000;
  }
  return t;
}

/** 太陽黄経が target になる時刻 (from の後で最初) */
export function findSunLongitude(from: number, target: number): number {
  const rate = 0.98564736; // 度/日
  let t = from + (norm360(target - sunLongitude(from)) / rate) * 86400000;
  for (let i = 0; i < 6; i++) {
    let err = norm360(target - sunLongitude(t));
    if (err > 180) err -= 360;
    t += (err / rate) * 86400000;
  }
  return t;
}

/* ---- 惑星 ---- */

type Elem = [number, number]; // [J2000 の値, 1 世紀あたりの変化]
interface Kepler { a: Elem; e: Elem; I: Elem; L: Elem; peri: Elem; node: Elem }

/** JPL 表 1 (1800–2050)。a は AU、角度は度 */
const ELEMENTS: Record<string, Kepler> = {
  mercury: { a: [0.38709927, 0.00000037], e: [0.20563593, 0.00001906], I: [7.00497902, -0.00594749], L: [252.2503235, 149472.67411175], peri: [77.45779628, 0.16047689], node: [48.33076593, -0.12534081] },
  venus: { a: [0.72333566, 0.0000039], e: [0.00677672, -0.00004107], I: [3.39467605, -0.0007889], L: [181.9790995, 58517.81538729], peri: [131.60246718, 0.00268329], node: [76.67984255, -0.27769418] },
  earth: { a: [1.00000261, 0.00000562], e: [0.01671123, -0.00004392], I: [-0.00001531, -0.01294668], L: [100.46457166, 35999.37244981], peri: [102.93768193, 0.32327364], node: [0, 0] },
  mars: { a: [1.52371034, 0.00001847], e: [0.0933941, 0.00007882], I: [1.84969142, -0.00813131], L: [-4.55343205, 19140.30268499], peri: [-23.94362959, 0.44441088], node: [49.55953891, -0.29257343] },
  jupiter: { a: [5.202887, -0.00011607], e: [0.04838624, -0.00013253], I: [1.30439695, -0.00183714], L: [34.39644051, 3034.74612775], peri: [14.72847983, 0.21252668], node: [100.47390909, 0.20469106] },
  saturn: { a: [9.53667594, -0.0012506], e: [0.05386179, -0.00050991], I: [2.48599187, 0.00193609], L: [49.95424423, 1222.49362201], peri: [92.59887831, -0.41897216], node: [113.66242448, -0.28867794] },
};

export const PLANETS = ["mercury", "venus", "mars", "jupiter", "saturn"] as const;
export type Planet = (typeof PLANETS)[number];

function heliocentric(name: string, T: number): [number, number, number] {
  const k = ELEMENTS[name];
  const v = (x: Elem) => x[0] + x[1] * T;
  const a = v(k.a), e = v(k.e), I = v(k.I), L = v(k.L), peri = v(k.peri), node = v(k.node);
  const w = peri - node;
  let M = norm360(L - peri);
  if (M > 180) M -= 360;
  const Mr = M * RAD;
  let E = Mr + e * Math.sin(Mr);
  for (let i = 0; i < 10; i++) E -= (E - e * Math.sin(E) - Mr) / (1 - e * Math.cos(E));
  const xp = a * (Math.cos(E) - e);
  const yp = a * Math.sqrt(1 - e * e) * Math.sin(E);
  const x = (cos(w) * cos(node) - sin(w) * sin(node) * cos(I)) * xp + (-sin(w) * cos(node) - cos(w) * sin(node) * cos(I)) * yp;
  const y = (cos(w) * sin(node) + sin(w) * cos(node) * cos(I)) * xp + (-sin(w) * sin(node) + cos(w) * cos(node) * cos(I)) * yp;
  const z = sin(w) * sin(I) * xp + cos(w) * sin(I) * yp;
  return [x, y, z];
}

/** 惑星の地心黄経 (その日の春分点基準に歳差を近似補正) */
export function planetLongitude(name: Planet, ms: number): number {
  const T = centuries(ms);
  const [px, py] = heliocentric(name, T);
  const [ex, ey] = heliocentric("earth", T);
  const lonJ2000 = Math.atan2(py - ey, px - ex) / RAD;
  return norm360(lonJ2000 + 1.3969713 * T);
}

/** 1 日あたりの黄経の変化 (負 = 逆行) */
export function planetSpeed(name: Planet, ms: number): number {
  const h = 43200000;
  let d = planetLongitude(name, ms + h) - planetLongitude(name, ms - h);
  if (d > 180) d -= 360;
  if (d < -180) d += 360;
  return d;
}

/** 速度の符号が変わる時刻 (留) を from 以降 maxDays 日以内で探す。無ければ null。
 *  外惑星でも逆行期間は 2 ヶ月以上、水星でも 3 週間あるので 4 日刻みで粗く探してから二分法で詰める
 *  (Workers 無料枠の CPU 10ms に収めるため。1 日刻みだと 5 倍遅い) */
export function nextStation(name: Planet, from: number, maxDays = 400): { at: number; turns: "retrograde" | "direct" } | null {
  const day = 86400000;
  const step = 4 * day;
  let prev = planetSpeed(name, from);
  for (let t = from + step; t <= from + maxDays * day; t += step) {
    const s = planetSpeed(name, t);
    if (Math.sign(s) !== Math.sign(prev)) {
      let lo = t - step, hi = t;
      for (let k = 0; k < 24; k++) {
        const mid = (lo + hi) / 2;
        if (Math.sign(planetSpeed(name, mid)) === Math.sign(prev)) lo = mid;
        else hi = mid;
      }
      return { at: (lo + hi) / 2, turns: s < 0 ? "retrograde" : "direct" };
    }
    prev = s;
  }
  return null;
}
