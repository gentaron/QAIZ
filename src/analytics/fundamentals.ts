import type { Consensus, Fundamentals, MetricScore, Scorecard } from "../types.ts";
import { isNum, median, percentileRanks, round, zscores, zToScore } from "./stats.ts";

/**
 * ファンダメンタルズのスコアカード。
 *
 * 核心は「絶対値では評価しない」こと。PER 12 倍が割安かどうかは
 * 銀行かソフトウェアかで正反対になる。ここでは必ずピア群 (同一セクター)
 * の中での相対位置に変換してから合成する。
 *
 * もう一つの原則は「異常値を欠損として落とす」。赤字企業の PER は
 * 負になり、それを「超割安」と読むと必ず事故る。指標ごとに現実的な
 * 定義域を置き、外れたら null にしてカバレッジを下げる。
 */

export interface MetricDef {
  key: string;
  label: string;
  unit: MetricScore["unit"];
  lowerIsBetter: boolean;
  weight: number;
  /** 値の定義域。外れたら欠損として扱う */
  domain: [number, number];
  get: (f: Fundamentals, c: Consensus | null) => number | null;
}

const v = (x: number | null | undefined): number | null => (isNum(x) ? x : null);

export const VALUATION_METRICS: MetricDef[] = [
  { key: "trailingPE",   label: "PER (実績)",     unit: "x", lowerIsBetter: true,  weight: 1.2, domain: [0.5, 200],  get: (f) => v(f.trailingPE) },
  { key: "forwardPE",    label: "PER (予想)",     unit: "x", lowerIsBetter: true,  weight: 1.4, domain: [0.5, 200],  get: (f) => v(f.forwardPE) },
  { key: "priceToBook",  label: "PBR",            unit: "x", lowerIsBetter: true,  weight: 1.2, domain: [0.05, 60],  get: (f) => v(f.priceToBook) },
  { key: "priceToSales", label: "PSR",            unit: "x", lowerIsBetter: true,  weight: 0.8, domain: [0.02, 80],  get: (f) => v(f.priceToSales) },
  { key: "evToEbitda",   label: "EV/EBITDA",      unit: "x", lowerIsBetter: true,  weight: 1.2, domain: [0.5, 100],  get: (f) => v(f.evToEbitda) },
  { key: "pegRatio",     label: "PEG",            unit: "x", lowerIsBetter: true,  weight: 0.8, domain: [0.05, 12],  get: (f) => v(f.pegRatio) },
  { key: "fcfYield",     label: "FCF利回り",      unit: "%", lowerIsBetter: false, weight: 1.2, domain: [-0.3, 0.5], get: (f) => v(f.fcfYield) },
  { key: "earningsYield",label: "益利回り",       unit: "%", lowerIsBetter: false, weight: 1.0, domain: [-0.2, 0.5], get: (f) => v(f.earningsYield) },
  { key: "dividendYield",label: "配当利回り",     unit: "%", lowerIsBetter: false, weight: 0.7, domain: [0, 0.20],   get: (f) => v(f.dividendYield) },
];

export const QUALITY_METRICS: MetricDef[] = [
  { key: "returnOnEquity",   label: "ROE",           unit: "%",     lowerIsBetter: false, weight: 1.5, domain: [-1, 2],    get: (f) => v(f.returnOnEquity) },
  { key: "returnOnAssets",   label: "ROA",           unit: "%",     lowerIsBetter: false, weight: 1.0, domain: [-0.5, 0.6],get: (f) => v(f.returnOnAssets) },
  { key: "returnOnInvestedCapital", label: "ROIC",   unit: "%",     lowerIsBetter: false, weight: 1.2, domain: [-0.5, 1],  get: (f) => v(f.returnOnInvestedCapital) },
  { key: "grossMargin",      label: "粗利益率",      unit: "%",     lowerIsBetter: false, weight: 0.9, domain: [0, 1],     get: (f) => v(f.grossMargin) },
  { key: "operatingMargin",  label: "営業利益率",    unit: "%",     lowerIsBetter: false, weight: 1.2, domain: [-0.5, 0.8],get: (f) => v(f.operatingMargin) },
  { key: "profitMargin",     label: "純利益率",      unit: "%",     lowerIsBetter: false, weight: 1.0, domain: [-0.5, 0.8],get: (f) => v(f.profitMargin) },
  { key: "debtToEquity",     label: "D/Eレシオ",     unit: "ratio", lowerIsBetter: true,  weight: 1.0, domain: [0, 500],   get: (f) => v(f.debtToEquity) },
  { key: "netDebtToEbitda",  label: "ネット有利子負債/EBITDA", unit: "x", lowerIsBetter: true, weight: 0.9, domain: [-5, 12], get: (f) => v(f.netDebtToEbitda) },
  { key: "currentRatio",     label: "流動比率",      unit: "ratio", lowerIsBetter: false, weight: 0.6, domain: [0.1, 10],  get: (f) => v(f.currentRatio) },
  { key: "interestCoverage", label: "インタレストカバレッジ", unit: "x", lowerIsBetter: false, weight: 0.7, domain: [-10, 100], get: (f) => v(f.interestCoverage) },
];

export const GROWTH_METRICS: MetricDef[] = [
  { key: "revenueGrowth",           label: "売上成長率 (前年比)", unit: "%", lowerIsBetter: false, weight: 1.3, domain: [-0.8, 3], get: (f) => v(f.revenueGrowth) },
  { key: "earningsGrowth",          label: "利益成長率 (前年比)", unit: "%", lowerIsBetter: false, weight: 1.3, domain: [-2, 5],   get: (f) => v(f.earningsGrowth) },
  { key: "earningsQuarterlyGrowth", label: "四半期利益成長率",    unit: "%", lowerIsBetter: false, weight: 1.0, domain: [-2, 5],   get: (f) => v(f.earningsQuarterlyGrowth) },
  { key: "revenue3yCagr",           label: "売上3年CAGR",         unit: "%", lowerIsBetter: false, weight: 1.0, domain: [-0.5, 2], get: (f) => v(f.revenue3yCagr) },
  { key: "ratingMomentum",          label: "レーティング改定",    unit: "score", lowerIsBetter: false, weight: 0.8, domain: [-2, 2], get: (_f, c) => v(c?.ratingMomentum) },
];

export interface PeerInput {
  symbol: string;
  fundamentals: Fundamentals | null;
  consensus: Consensus | null;
}

/** 定義域でフィルタした生値を取り出す */
function rawValue(def: MetricDef, p: PeerInput): number | null {
  if (!p.fundamentals) return null;
  const x = def.get(p.fundamentals, p.consensus);
  if (!isNum(x)) return null;
  if (x < def.domain[0] || x > def.domain[1]) return null;
  return x;
}

/**
 * ピア群に対して 1 つのスコアカードを作る。
 *
 * 戻り値はピア群の全メンバー分。ある銘柄だけ計算し直す、という
 * 使い方はできない (相対評価なので当然だが、明示しておく)。
 */
export function buildScorecards(
  peers: PeerInput[],
  metrics: MetricDef[]
): Map<string, Scorecard> {
  const perMetric = metrics.map((def) => {
    const raw = peers.map((p) => rawValue(def, p));
    // 「小さいほど良い」指標は符号を反転してから Z を取る。
    // こうしておくと以降のレイヤーは「Z が高い = 良い」だけを見ればよい。
    const oriented = raw.map((x) => (x === null ? null : def.lowerIsBetter ? -x : x));
    const z = zscores(oriented, { winsorizeAt: 0.05, robust: true });
    const pct = percentileRanks(oriented);
    const med = median(raw.filter(isNum));
    return { def, raw, z, pct, med };
  });

  const out = new Map<string, Scorecard>();
  peers.forEach((p, i) => {
    const ms: MetricScore[] = [];
    let acc = 0;
    let wsum = 0;
    let available = 0;
    for (const m of perMetric) {
      const zi = m.z[i];
      ms.push({
        key: m.def.key,
        label: m.def.label,
        value: round(m.raw[i], 5),
        z: round(zi, 3),
        percentile: round(m.pct[i], 1),
        peerMedian: round(m.med, 5),
        lowerIsBetter: m.def.lowerIsBetter,
        unit: m.def.unit,
      });
      if (isNum(zi)) {
        acc += zi * m.def.weight;
        wsum += m.def.weight;
        available++;
      }
    }
    const coverage = metrics.length > 0 ? available / metrics.length : 0;
    // カバレッジが低すぎるスコアは出さない。1 指標だけで
    // 「バリュエーション 92 点」と表示するのは嘘に近い。
    const score = wsum > 0 && coverage >= 0.3 ? zToScore(acc / wsum) : null;
    out.set(p.symbol, { score, metrics: ms, coverage: round(coverage, 2)! });
  });
  return out;
}

/**
 * Yahoo 等から取れた素の値から派生指標を埋める。
 * 取れなかったものは null のまま。ここで推定値を入れると
 * 「実測」と「推定」が区別できなくなる。
 */
/**
 * 決算通貨と取引通貨が食い違うか。どちらかが不明なら false (判定できない)。
 * 大文字小文字も区別する: Yahoo はペンス建てを "GBp"、ポンドを "GBP" と書き分ける (100 倍違う)。
 */
export function currencyMismatch(
  f: Pick<Fundamentals, "currency" | "priceCurrency" | "valueCurrency">,
  fallbackPriceCurrency?: string | null
): boolean {
  const price = f.valueCurrency ?? f.priceCurrency ?? fallbackPriceCurrency ?? null;
  return !!f.currency && !!price && f.currency !== price;
}

/**
 * 補助単位で取引される通貨。Yahoo は LSE の株価をペンス ("GBp") で返す。
 * 実物で確認できたのは GBp だけなので、他 (ZAc 等) は足さない (CLAUDE.md: 推測で実装しない)。
 */
export const MINOR_UNITS: Record<string, { major: string; factor: number }> = {
  GBp: { major: "GBP", factor: 100 },
};

/** a が b の ±15% 以内か */
const near = (a: number, b: number) => b > 0 && Math.abs(a / b - 1) <= 0.15;

/**
 * 株価が補助単位 (ペンス) の銘柄の、単位ずれを直す。
 *
 * Yahoo の priceToBook は LSE 銘柄で「ペンスの株価 ÷ 主単位の 1 株純資産」になっており、
 * 本来の約 100 倍になる (シェル 142 倍、RELX 4,333 倍を観測)。時価総額の単位は銘柄で
 * 確かめようがないので **仮定せず検算する**:
 *   時価総額 ÷ 発行済株数 が 株価/100 に近い → 時価総額は主単位 (GBP)
 *   時価総額 ÷ 発行済株数 が 株価     に近い → 時価総額は補助単位 → 100 で割る
 *   どちらでもない・材料が無い          → 単位不明のまま (通貨不一致として派生指標を止める)
 * PBR は Yahoo の値を使わず、決算通貨が主単位と同じときだけ 株価/100 ÷ 1 株純資産 で作り直す。
 * PER は自前の再計算と比べて約 100 倍ずれていたときだけ置き換える。
 *
 * @param priceMinor 補助単位の株価 (Yahoo price.regularMarketPrice)
 */
export const UNIT_NORMALIZATION = "minor-unit/v1";

/** 移行で消して作り直す派生項目。deriveFundamentals (put) と normalizeMinorUnit (自己資本) が必ず作り直すもの */
const REBUILT_BY_MIGRATION = [
  "earningsYield", "fcfYield", "evToFcf", "evToSales", "ebitdaMargin", "netDebtToEbitda",
  "returnOnInvestedCapital", "interestCoverage", "totalEquityValue",
] as const satisfies readonly (keyof Fundamentals)[];

export function normalizeMinorUnit(f: Fundamentals, priceMinor: number | null): Fundamentals {
  const unit = f.priceCurrency ? MINOR_UNITS[f.priceCurrency] : undefined;
  if (!unit) return f;
  const out: Fundamentals = { ...f, unitNormalization: UNIT_NORMALIZATION };
  const src = { ...f.fieldSources };
  const px = isNum(priceMinor) && priceMinor > 0 ? priceMinor / unit.factor : null;
  const tag = `${f.priceCurrency}→${unit.major}`;

  // 1. 時価総額の単位を検算する
  let scale: number | null = null;
  if (px !== null && isNum(f.marketCap) && f.marketCap > 0 && isNum(f.sharesOutstanding) && f.sharesOutstanding > 0) {
    const perShare = f.marketCap / f.sharesOutstanding;
    if (near(perShare, px)) scale = 1;
    else if (near(perShare, px * unit.factor)) scale = 1 / unit.factor;
  }
  if (scale === null) {
    // 何度当てても注記が伸びないようにする (移行の再挑戦で毎回付け足していた: 独立検証の再検証)
    const note = `単位未検算 (${tag})`;
    const base = src.marketCap ?? "?";
    src.marketCap = base.includes(note) ? base : `${base} / ${note}`;
  } else {
    out.valueCurrency = unit.major;
    if (scale !== 1) {
      out.marketCap = f.marketCap! * scale;
      src.marketCap = `${src.marketCap ?? "yahoo"} ×1/${unit.factor} (${tag}、株数×株価で検算)`;
      // EV は時価総額と同じ単位で来る前提を、桁で確かめてから同じ倍率を掛ける
      if (isNum(f.enterpriseValue) && f.enterpriseValue / f.marketCap! > 0.2 && f.enterpriseValue / f.marketCap! < 5) {
        out.enterpriseValue = f.enterpriseValue * scale;
        src.enterpriseValue = `${src.enterpriseValue ?? "yahoo"} ×1/${unit.factor} (${tag})`;
      } else if (isNum(f.enterpriseValue)) {
        out.enterpriseValue = null;
        src.enterpriseValue = `skipped:単位を確かめられない (${tag})`;
      }
      // Yahoo が補助単位の EV から作った倍率は 100 倍ずれている可能性があるので使わない
      for (const k of ["evToEbitda", "evToSales"] as const) {
        if (isNum(out[k])) {
          out[k] = null;
          src[k] = `skipped:EV が補助単位 (${tag})`;
        }
      }
    }
  }

  // 2. PBR を作り直す
  const bv = f.bookValuePerShare;
  if (px !== null && f.currency === unit.major && isNum(bv) && bv > 0) {
    out.priceToBook = px / bv;
    src.priceToBook = `derived:株価(${tag})/1株純資産`;
  } else if (isNum(f.priceToBook)) {
    out.priceToBook = null;
    src.priceToBook = `skipped:Yahoo の PBR は${f.priceCurrency}建てで約${unit.factor}倍ずれる。決算通貨 ${f.currency ?? "不明"} では作り直せない`;
  }

  // 3. PER: 再計算できて、Yahoo の値がちょうど factor 倍ずれていたときだけ直す
  for (const [k, eps] of [["trailingPE", f.trailingEps], ["forwardPE", f.forwardEps]] as const) {
    const yv = f[k];
    if (px === null || f.currency !== unit.major || !isNum(eps) || eps <= 0 || !isNum(yv)) continue;
    const mine = px / eps;
    if (near(yv, mine * unit.factor)) {
      out[k] = mine;
      src[k] = `derived:株価(${tag})/EPS (Yahoo 値が${unit.factor}倍ずれていた)`;
    }
  }

  // 4. 自己資本 = 時価総額 / PBR は、直した値で作り直す
  out.totalEquityValue =
    isNum(out.marketCap) && isNum(out.priceToBook) && out.priceToBook > 0 && out.valueCurrency
      ? out.marketCap / out.priceToBook
      : null;
  if (out.totalEquityValue === null) delete src.totalEquityValue;
  else src.totalEquityValue = "derived:時価総額/PBR";

  out.fieldSources = src;
  return out;
}

/**
 * 保存済みのファンダを、いまの単位正規化で移行する (ZERO-011)。
 *
 * ファンダは自分のシャードの番が来て予算が残ったときしか取り直さず、それ以外は前回の値を
 * 引き継ぐ。だから #97 (2026-12-02) より前に保存された英国株の PBR は、修正後も 100 倍のまま
 * 残っていた (GSK.L 406 倍、SGE.L 2,533 倍など)。
 *
 * - 目印 (unitNormalization) が今の版なら何もしない (二重に当てない)
 * - 取引通貨は記録にあればそれ、無ければ価格系列の通貨 (取得元が返した値) を使う
 * - 補助単位でなければ何もしない (目印も付けない)
 * normalizeMinorUnit は Yahoo の PBR を割るのではなく株価と 1 株純資産から作り直すので、
 * 万一 2 回当たっても値は変わらない (冪等)。それでも目印で 1 回に限る。
 */
export function migrateStoredFundamentals(f: Fundamentals, price: { last: number; currency: string | null | undefined }): Fundamentals {
  if (f.unitNormalization === UNIT_NORMALIZATION) return f;
  const pc = f.priceCurrency ?? price.currency ?? null;
  if (!pc || !MINOR_UNITS[pc]) return f;
  // 古い式で作った派生値を消してから作り直す。deriveFundamentals は空欄しか埋めないので、消さないと
  // 100 倍の PER から作った益利回りや、古い自己資本から作った ROIC が残る (独立検証で確認)。
  // 消すのは「この後で必ず作り直せる」項目だけ (許可リスト)。PER・PBR は消さない:
  // normalizeMinorUnit は Yahoo の値が無いと PER を作れないので、#97 以降に直した PER を消すと戻らない
  // (再検証で確認: 移行で正しい PER が null になっていた)
  const cleared: Fundamentals = { ...f, priceCurrency: pc, fieldSources: { ...f.fieldSources } };
  for (const k of REBUILT_BY_MIGRATION) {
    const how = f.fieldSources[k];
    if (how === undefined || !/^(derived|skipped):/.test(how)) continue;
    (cleared[k] as number | null) = null;
    delete cleared.fieldSources[k];
  }
  const out = deriveFundamentals(normalizeMinorUnit(cleared, isNum(price.last) ? price.last : null));
  // 時価総額の単位を検算できなかった記録 (株価が大きく動いた等) には目印を付けず、次の回に再挑戦する
  if (!out.valueCurrency) {
    const retry: Fundamentals = { ...out };
    delete retry.unitNormalization;
    return retry;
  }
  return out;
}

export function deriveFundamentals(f: Fundamentals): Fundamentals {
  const out = { ...f };
  const src = { ...f.fieldSources };
  const put = (key: keyof Fundamentals, value: number | null, how: string) => {
    if (value !== null && !isNum(out[key] as number | null)) {
      (out[key] as number | null) = value;
      src[key] = how;
    }
  };

  if (isNum(f.trailingPE) && f.trailingPE > 0) {
    put("earningsYield", 1 / f.trailingPE, "derived:1/PER");
  }

  // 時価総額・企業価値 (取引通貨) と、決算書の金額 (決算通貨) を割り算する指標は、
  // 通貨が違えば単位がずれる (台湾ドル建て決算の米国 ADR なら約 30 倍)。
  // 為替で換算すると換算レートの時点という別の問題を持ち込むので、計算しない。
  // 理由は fieldSources に残し、「取れなかった」と「わざと計算しなかった」を区別する。
  const mixed = currencyMismatch(f);
  const skip = (key: keyof Fundamentals) => {
    if (!isNum(out[key] as number | null)) src[key] = `skipped:通貨不一致 (決算 ${f.currency} / 取引 ${f.priceCurrency})`;
  };
  if (mixed) {
    skip("fcfYield");
    skip("evToFcf");
    skip("evToSales");
    skip("returnOnInvestedCapital");
  }

  if (!mixed && isNum(f.freeCashflowValue) && isNum(f.marketCap) && f.marketCap > 0) {
    put("fcfYield", f.freeCashflowValue / f.marketCap, "derived:FCF/時価総額");
  }
  if (!mixed && isNum(f.freeCashflowValue) && isNum(f.enterpriseValue) && f.freeCashflowValue > 0) {
    put("evToFcf", f.enterpriseValue / f.freeCashflowValue, "derived:EV/FCF");
  }
  if (isNum(f.ebitdaValue) && isNum(f.revenueValue) && f.revenueValue > 0) {
    put("ebitdaMargin", f.ebitdaValue / f.revenueValue, "derived:EBITDA/売上");
  }
  if (isNum(f.ebitdaValue) && f.ebitdaValue > 0 && isNum(f.totalDebt)) {
    const net = f.totalDebt - (isNum(f.totalCash) ? f.totalCash : 0);
    put("netDebtToEbitda", net / f.ebitdaValue, "derived:(有利子負債-現金)/EBITDA");
  }
  if (!mixed && isNum(f.enterpriseValue) && isNum(f.revenueValue) && f.revenueValue > 0) {
    put("evToSales", f.enterpriseValue / f.revenueValue, "derived:EV/売上");
  }
  // ROIC ≒ NOPAT / (有利子負債 + 自己資本)。税率は開示が無いので 25% を仮定し、
  // その仮定を fieldSources に残す。仮定を隠した指標は使い物にならない。
  // 自己資本は 時価総額/PBR から出しているので取引通貨、EBIT と負債は決算通貨
  if (!mixed && isNum(f.ebitValue) && isNum(f.totalDebt) && isNum(f.totalEquityValue)) {
    const capital = f.totalDebt + f.totalEquityValue;
    if (capital > 0) put("returnOnInvestedCapital", (f.ebitValue * 0.75) / capital, "derived:NOPAT/投下資本 (実効税率25%仮定)");
  }
  if (isNum(f.ebitValue) && isNum(f.interestExpenseValue) && f.interestExpenseValue > 0) {
    put("interestCoverage", f.ebitValue / f.interestExpenseValue, "derived:EBIT/支払利息");
  }
  out.fieldSources = src;
  return out;
}
