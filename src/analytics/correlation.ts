import type { Bar, CorrelationBlock } from "../types.ts";
import { mean, round } from "./stats.ts";

/**
 * 相関構造の分析。
 *
 * 分散投資が効いているかどうかは、銘柄数ではなく相関で決まる。
 * ここでは 3 つを出す:
 *   1. 相関行列 (ペア単位)
 *   2. 平均ペア相関 — 高いほど「全部が一緒に動く」相場
 *   3. 第1主成分の寄与率 — 市場全体が 1 本の因子で説明できる度合い
 * さらに相関距離で階層クラスタリングし、「実質いくつの塊に分かれているか」
 * を出す。10 銘柄持っていても塊が 2 つなら、分散は 2 本ぶんしかない。
 */

export interface CorrInput {
  symbol: string;
  label: string;
  bars: Bar[];
}

/** 共通サンプルがこれ未満なら、その銘柄を外す (相関 1 本の標準誤差が ~0.16 を超える) */
const MIN_COMMON_DAYS = 40;

/**
 * 相関行列。
 *
 * 以前はペアごとに重なった期間で相関を取り、計算できなかったペアに 0 を
 * 入れていた。これには 2 つ問題がある。
 *  - 「関係が分からない」と「無相関」は違う。0 を入れると、データの無い
 *    銘柄ほど分散が効いているように見える。
 *  - ペアごとに標本が違う行列は正半定値になる保証が無く、その上で
 *    固有値 (PCA) やクラスタリングをすると結果の意味が定まらない。
 *
 * 今は **全銘柄に共通する営業日** だけで 1 つの標本を作る。
 *  - 共通日が足りない銘柄は行列から外し、excluded に理由を残す (該当セルは null)
 *  - 表示用の matrix は生の標本相関 (共通標本なので正半定値)
 *  - PCA とクラスタリングには Ledoit–Wolf (2004) の線形縮小をかけた行列を使う。
 *    標本が銘柄数に対して短いとき、生の相関は極端な値に振れやすいため。
 *
 * 市場ごとに引け時刻が違う (日本は米国より先に引ける) ので、日次の相関は
 * 地域をまたぐペアで構造的に低めに出る。これは補正していない (caveats に明記)。
 */
export function correlationMatrix(
  inputs: CorrInput[],
  window = 126
): CorrelationBlock | null {
  const n = inputs.length;
  if (n < 3) return null;

  const dayKey = (t: number) => Math.floor(t / 86400);
  const closes = inputs.map((inp) => {
    const m = new Map<number, number>();
    for (const b of inp.bars) if (b.c > 0) m.set(dayKey(b.t), b.c);
    return m;
  });

  // 共通日が足りる集合になるまで、日数の最も少ない銘柄から外していく
  let active = inputs.map((_, i) => i);
  const excluded: CorrelationBlock["excluded"] = [];
  let common: number[] = [];
  while (active.length >= 3) {
    const base = active.reduce((a, b) => (closes[a].size <= closes[b].size ? a : b));
    common = [...closes[base].keys()]
      .filter((d) => active.every((i) => closes[i].has(d)))
      .sort((a, b) => a - b);
    if (common.length - 1 >= MIN_COMMON_DAYS) break;
    excluded.push({
      symbol: inputs[base].symbol,
      reason: `共通の営業日が不足 (この銘柄の価格 ${closes[base].size} 日)`,
    });
    active = active.filter((i) => i !== base);
  }
  if (active.length < 3) return null;

  const days = common.slice(-(window + 1));
  const T = days.length - 1;
  const k = active.length;

  // 標準化リターン (T × k)
  const X: number[][] = Array.from({ length: T }, () => new Array(k).fill(0));
  for (let a = 0; a < k; a++) {
    const m = closes[active[a]];
    const r: number[] = [];
    for (let t = 1; t <= T; t++) r.push(Math.log(m.get(days[t])! / m.get(days[t - 1])!));
    const mu = r.reduce((x, y) => x + y, 0) / T;
    const sd = Math.sqrt(r.reduce((x, y) => x + (y - mu) ** 2, 0) / T);
    if (!(sd > 1e-12)) {
      // 価格が動いていない系列は相関が定義できない
      excluded.push({ symbol: inputs[active[a]].symbol, reason: "期間中の価格変動がゼロ" });
      for (let t = 0; t < T; t++) X[t][a] = NaN;
      continue;
    }
    for (let t = 0; t < T; t++) X[t][a] = (r[t] - mu) / sd;
  }
  const keep = active.map((_, a) => a).filter((a) => Number.isFinite(X[0][a]));
  if (keep.length < 3) return null;
  const idx = keep.map((a) => active[a]);
  const Z = X.map((row) => keep.map((a) => row[a]));
  const m = idx.length;

  const sample = new Array(m * m).fill(0);
  for (let i = 0; i < m; i++) {
    for (let j = i; j < m; j++) {
      let acc = 0;
      for (let t = 0; t < T; t++) acc += Z[t][i] * Z[t][j];
      const v = i === j ? 1 : clampCorr(acc / T);
      sample[i * m + j] = v;
      sample[j * m + i] = v;
    }
  }

  const shrinkage = ledoitWolfIntensity(Z, sample, m);
  const shrunk = sample.map((v, q) =>
    Math.floor(q / m) === q % m ? 1 : (1 - shrinkage) * v
  );

  // 全体の行列に戻す。外した銘柄の行・列は null (0 ではない)
  const matrix: (number | null)[] = new Array(n * n).fill(null);
  const pairs: number[] = [];
  for (let i = 0; i < m; i++) {
    for (let j = 0; j < m; j++) {
      matrix[idx[i] * n + idx[j]] = round(sample[i * m + j], 4)!;
      if (j > i) pairs.push(sample[i * m + j]);
    }
  }

  const { share, loadings } = principalComponent(shrunk, m);
  const fullLoadings: (number | null)[] = new Array(n).fill(null);
  idx.forEach((g, i) => {
    fullLoadings[g] = round(loadings[i], 4)!;
  });
  const included = idx.map((g) => inputs[g].symbol);
  const eig = symmetricEigenvalues(sample, m);

  return {
    symbols: inputs.map((i) => i.symbol),
    labels: inputs.map((i) => i.label),
    matrix,
    window,
    observations: T,
    included,
    excluded,
    meanPairwise: round(mean(pairs) ?? 0, 4)!,
    shrinkage: round(shrinkage, 4)!,
    minEigenvalue: round(Math.min(...eig), 6)!,
    pc1Share: round(share, 4)!,
    pc1Loadings: fullLoadings,
    clusters: clusterByCorrelation(shrunk, m, included),
    caveats: [
      `全銘柄に共通する ${T} 営業日の日次対数リターンで計算。`,
      "市場ごとに引け時刻が違うため、地域をまたぐペアの相関は低めに出る (未補正)。",
      "PCA とクラスタは Ledoit–Wolf 縮小後の行列、表の数値は縮小前の標本相関。",
    ],
  };
}

function clampCorr(x: number): number {
  return Math.max(-1, Math.min(1, x));
}

/**
 * Ledoit–Wolf (2004) "A well-conditioned estimator for large-dimensional
 * covariance matrices" の縮小強度 δ ∈ [0,1]。縮小先は単位行列。
 *
 *   d² = ‖S − I‖²_F / N
 *   b² = min( (1/T²) Σ_t ‖x_t x_tᵀ − S‖²_F / N , d² )
 *   δ  = b² / d²
 *
 * 入力は標準化済みなので tr(S)/N = 1、縮小先のスケールは 1 になる。
 */
export function ledoitWolfIntensity(Z: number[][], S: number[], n: number): number {
  const T = Z.length;
  if (T < 2 || n < 2) return 0;
  let d2 = 0;
  for (let i = 0; i < n; i++)
    for (let j = 0; j < n; j++) d2 += (S[i * n + j] - (i === j ? 1 : 0)) ** 2;
  d2 /= n;
  if (d2 < 1e-12) return 0;
  let b2 = 0;
  for (let t = 0; t < T; t++) {
    let acc = 0;
    for (let i = 0; i < n; i++)
      for (let j = 0; j < n; j++) acc += (Z[t][i] * Z[t][j] - S[i * n + j]) ** 2;
    b2 += acc / n;
  }
  b2 /= T * T;
  return Math.max(0, Math.min(1, Math.min(b2, d2) / d2));
}

/** 対称行列の固有値 (巡回ヤコビ法)。正半定値の検査用で、n は高々数十を想定 */
export function symmetricEigenvalues(matrix: number[], n: number, sweeps = 60): number[] {
  const a = matrix.slice();
  for (let s = 0; s < sweeps; s++) {
    let off = 0;
    for (let p = 0; p < n; p++) for (let q = p + 1; q < n; q++) off += a[p * n + q] ** 2;
    if (off < 1e-20) break;
    for (let p = 0; p < n; p++) {
      for (let q = p + 1; q < n; q++) {
        const apq = a[p * n + q];
        if (Math.abs(apq) < 1e-15) continue;
        const theta = (a[q * n + q] - a[p * n + p]) / (2 * apq);
        const t = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
        const c = 1 / Math.sqrt(t * t + 1);
        const sn = t * c;
        for (let r = 0; r < n; r++) {
          const arp = a[r * n + p];
          const arq = a[r * n + q];
          a[r * n + p] = c * arp - sn * arq;
          a[r * n + q] = sn * arp + c * arq;
        }
        for (let r = 0; r < n; r++) {
          const apr = a[p * n + r];
          const aqr = a[q * n + r];
          a[p * n + r] = c * apr - sn * aqr;
          a[q * n + r] = sn * apr + c * aqr;
        }
      }
    }
  }
  return Array.from({ length: n }, (_, i) => a[i * n + i]);
}

/**
 * 冪乗法で相関行列の第1固有ベクトル/固有値を求める。
 * 相関行列はトレースが n なので、寄与率 = λ1 / n。
 */
export function principalComponent(
  matrix: number[],
  n: number,
  iterations = 200
): { share: number; loadings: number[]; eigenvalue: number } {
  let v = new Array(n).fill(1 / Math.sqrt(n));
  let lambda = 0;
  for (let it = 0; it < iterations; it++) {
    const w = new Array(n).fill(0);
    for (let i = 0; i < n; i++) {
      let acc = 0;
      for (let j = 0; j < n; j++) acc += matrix[i * n + j] * v[j];
      w[i] = acc;
    }
    const norm = Math.sqrt(w.reduce((a, b) => a + b * b, 0));
    if (norm < 1e-12) break;
    const next = w.map((x) => x / norm);
    const delta = next.reduce((a, x, i) => a + Math.abs(x - v[i]), 0);
    v = next;
    lambda = norm;
    if (delta < 1e-10) break;
  }
  // 符号は任意なので、多数派が正になるよう揃える (読みやすさのため)
  const positives = v.filter((x) => x > 0).length;
  if (positives < n / 2) v = v.map((x) => -x);
  return { share: n > 0 ? lambda / n : 0, loadings: v, eigenvalue: lambda };
}

/**
 * 相関距離 d = √(2(1−ρ)) による平均連結の階層クラスタリング。
 * しきい値で切って平坦なクラスタにする。
 */
export function clusterByCorrelation(
  matrix: number[],
  n: number,
  symbols: string[],
  threshold = 1.0
): { id: number; symbols: string[] }[] {
  const dist = (i: number, j: number) => Math.sqrt(Math.max(0, 2 * (1 - matrix[i * n + j])));

  let groups: number[][] = Array.from({ length: n }, (_, i) => [i]);
  const groupDist = (a: number[], b: number[]) => {
    let acc = 0;
    for (const i of a) for (const j of b) acc += dist(i, j);
    return acc / (a.length * b.length);
  };

  while (groups.length > 1) {
    let best = Infinity;
    let bi = -1;
    let bj = -1;
    for (let i = 0; i < groups.length; i++) {
      for (let j = i + 1; j < groups.length; j++) {
        const d = groupDist(groups[i], groups[j]);
        if (d < best) {
          best = d;
          bi = i;
          bj = j;
        }
      }
    }
    if (best > threshold || bi < 0) break;
    const merged = [...groups[bi], ...groups[bj]];
    groups = groups.filter((_, k) => k !== bi && k !== bj);
    groups.push(merged);
  }

  return groups
    .sort((a, b) => b.length - a.length)
    .map((g, id) => ({ id, symbols: g.map((i) => symbols[i]).sort() }));
}
