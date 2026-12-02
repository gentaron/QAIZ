import type { Consensus, Fundamentals } from "../types.ts";
import { isNum } from "./stats.ts";

/**
 * 期待の検証 — 株価に織り込まれた成長を逆算し、それを否定しうる材料を並べる。
 *
 * 問いは「良い会社か」ではなく「いまの値段は、どんな未来を前提にしているか」。
 *
 * ここで出す数字は**予測ではない**。
 *   - 逆算成長率は、仮定した割引率・期間・永久成長率のもとで現在の時価総額と
 *     釣り合う FCF 成長率。仮定を変えれば値は大きく動く (だから感応度を必ず併記する)
 *   - 反証チェックは、仮説を壊しうる材料が「いま出ているか」の点検で、売り推奨ではない
 *
 * 見通しスコア (13 本の柱) にもファクター合成にも入れない。予測力を検証していないため。
 *
 * 入力の注意:
 *   - freeCashflowValue は Yahoo financialData.freeCashflow (直近 12 ヶ月)。
 *     Yahoo はこれを Levered FCF (利払い後) として表示しているが、算出式の一次資料は
 *     確認できていない。利払い後なら株主に帰属する額なので、時価総額 (企業価値ではない)
 *     と突き合わせる
 *   - 決算通貨 (fundamentals.currency) と取引通貨が違う銘柄 (台湾企業の米国 ADR 等) は、
 *     FCF と時価総額の単位が揃わないので計算しない
 */

/** 逆算に使う仮定。UI と API に必ず一緒に出す */
export const DCF_ASSUMPTIONS = {
  /** 明示的に成長を置く年数 */
  years: 10,
  /** その後の永久成長率 */
  terminalGrowth: 0.025,
  /** 割引率 (株主資本コスト) の感応度。中央値を代表として使う */
  discountRates: [0.08, 0.10, 0.12] as const,
  /** 探索範囲。これを超える成長が要る場合は「範囲外」として返す */
  growthBounds: [-0.5, 1.0] as const,
  /**
   * FCF 利回りがこれ未満なら順位に入れない。値段が FCF の 200 倍を超えると、
   * FCF が少し動くだけで逆算成長が大きく振れる (利回り 0.05% → 78%、0.2% → 54%)。
   * 閾値は経験則で、最適化したものではない
   */
  minFcfYieldForRanking: 0.005,
} as const;

export interface ImpliedGrowth {
  discountRate: number;
  /** 年率。範囲外なら null で、beyond に向きを入れる */
  growth: number | null;
  beyond: "above" | "below" | null;
}

export interface ExpectationCheck {
  id: string;
  label: string;
  /** "flag" = 否定材料が出ている / "clear" = 出ていない / "unknown" = データが無く判定不能 */
  status: "flag" | "clear" | "unknown";
  value: number | null;
  /** 判定条件を文章で。閾値は経験則で、統計的に最適化したものではない */
  rule: string;
  /** なぜこれが投資仮説を壊しうるか。逆の読み方がある場合はそれも書く */
  why: string;
}

export interface ExpectationsResult {
  available: boolean;
  /** available=false のときの理由 */
  reason: string | null;
  assumptions: typeof DCF_ASSUMPTIONS;
  fcf: number | null;
  marketCap: number | null;
  fcfYield: number | null;
  implied: ImpliedGrowth[];
  /** 観測された成長 (売上ベース)。比較対象として出す。FCF 成長ではない点に注意 */
  observedGrowth: { revenueGrowth: number | null; revenue3yCagr: number | null };
  /**
   * 代表割引率 (10%) での逆算成長 − 3 年平均の売上成長 (無ければ直近)。正 = 実績より高い成長を前提にしている。
   * 以前は観測成長の「大きい方」を引いていたので、いつも楽観側に寄り、壊れた 3 年平均がそのまま入っていた
   */
  expectationGap: number | null;
  /** 直近・3 年平均それぞれとの差。どちらを基準にするかで読みが変わるので両方出す */
  gaps: { vsRecent: number | null; vs3y: number | null };
  /** 何を基準に expectationGap を出したか */
  gapBasis: "3y" | "recent" | null;
  /** FCF 利回りが小さすぎて逆算が不安定 (順位に入れない) */
  fragile: boolean;
  checks: ExpectationCheck[];
  flagCount: number;
  knownCount: number;
  /** 同じデータから読める強気・弱気の観測。どちらか一方に寄せない */
  bull: string[];
  bear: string[];
}

/**
 * 現在価値: F0 を起点に years 年は g で伸ばし、その後は gT で永久に伸びる FCF を r で割り引く。
 * F0 自体は「直近 12 ヶ月」の実績なので、t=1 から数える。
 */
export function presentValue(f0: number, g: number, r: number, years: number, gT: number): number {
  let pv = 0;
  let f = f0;
  for (let t = 1; t <= years; t++) {
    f *= 1 + g;
    pv += f / Math.pow(1 + r, t);
  }
  const terminal = (f * (1 + gT)) / (r - gT);
  return pv + terminal / Math.pow(1 + r, years);
}

/** 時価総額と釣り合う g を二分法で求める。PV は g について単調増加 (f0 > 0 のとき) */
export function impliedGrowth(
  f0: number,
  value: number,
  r: number,
  years = DCF_ASSUMPTIONS.years,
  gT = DCF_ASSUMPTIONS.terminalGrowth,
  bounds: readonly [number, number] = DCF_ASSUMPTIONS.growthBounds
): ImpliedGrowth {
  if (!(f0 > 0) || !(value > 0) || !(r > gT)) return { discountRate: r, growth: null, beyond: null };
  let [lo, hi] = bounds;
  if (presentValue(f0, hi, r, years, gT) < value) return { discountRate: r, growth: null, beyond: "above" };
  if (presentValue(f0, lo, r, years, gT) > value) return { discountRate: r, growth: null, beyond: "below" };
  for (let i = 0; i < 80; i++) {
    const mid = (lo + hi) / 2;
    if (presentValue(f0, mid, r, years, gT) < value) lo = mid;
    else hi = mid;
  }
  return { discountRate: r, growth: (lo + hi) / 2, beyond: null };
}

function check(
  id: string,
  label: string,
  value: number | null,
  isFlag: (v: number) => boolean,
  rule: string,
  why: string
): ExpectationCheck {
  return { id, label, value, status: value === null ? "unknown" : isFlag(value) ? "flag" : "clear", rule, why };
}

const pctText = (x: number) => `${x >= 0 ? "+" : ""}${(x * 100).toFixed(1)}%`;

/**
 * @param priceCurrency 取引通貨 (instrument.currency)。決算通貨と違えば逆算しない
 */
export function analyzeExpectations(
  f: Fundamentals | null,
  c: Consensus | null,
  priceCurrency: string | null
): ExpectationsResult {
  const base: ExpectationsResult = {
    available: false,
    reason: null,
    assumptions: DCF_ASSUMPTIONS,
    fcf: null,
    marketCap: null,
    fcfYield: null,
    implied: [],
    observedGrowth: { revenueGrowth: null, revenue3yCagr: null },
    expectationGap: null,
    gaps: { vsRecent: null, vs3y: null },
    gapBasis: null,
    fragile: false,
    checks: [],
    flagCount: 0,
    knownCount: 0,
    bull: [],
    bear: [],
  };
  if (!f) return { ...base, reason: "ファンダメンタルズが未取得" };

  const num = (x: number | null | undefined) => (isNum(x) ? x : null);
  const fcf = num(f.freeCashflowValue);
  const ocf = num(f.operatingCashflowValue);
  const rev = num(f.revenueValue);
  const mcap = num(f.marketCap);
  const revG = num(f.revenueGrowth);
  const rev3 = num(f.revenue3yCagr);

  // 通貨がわからない・食い違う場合は、FCF を使う計算を全部止める。
  // レコード自身の取引通貨を優先し、無い古いレコードだけ銘柄マスターの通貨で代用する
  // 時価総額の単位 (valueCurrency) があればそれを使う。GBp の英国株は時価総額を GBP に検算済み
  const trading = f.valueCurrency ?? f.priceCurrency ?? priceCurrency;
  const currencyOk = !!f.currency && !!trading && f.currency === trading;
  const currencyNote = !f.currency || !trading
    ? "決算通貨か取引通貨が不明"
    : `決算通貨 ${f.currency} と取引通貨 ${trading} が異なる`;

  const fcfUsable = currencyOk ? fcf : null;
  const fcfYield = fcfUsable !== null && mcap !== null && mcap > 0 ? fcfUsable / mcap : null;

  let implied: ImpliedGrowth[] = [];
  let reason: string | null = null;
  if (!currencyOk) reason = `${currencyNote}ため、FCF と時価総額を突き合わせない`;
  else if (fcf === null || mcap === null) reason = "FCF か時価総額が未取得";
  else if (fcf <= 0) reason = "直近 12 ヶ月の FCF が 0 以下なので成長率を逆算できない (いまの値段は、黒字化そのものを前提にしている)";
  else implied = DCF_ASSUMPTIONS.discountRates.map((r) => impliedGrowth(fcf, mcap, r));

  const mid = implied.find((x) => x.discountRate === 0.10) ?? null;
  const midG = mid?.growth ?? (mid?.beyond === "above" ? DCF_ASSUMPTIONS.growthBounds[1] : null);
  const vsRecent = midG !== null && revG !== null ? midG - revG : null;
  const vs3y = midG !== null && rev3 !== null ? midG - rev3 : null;
  const gapBasis = vs3y !== null ? "3y" : vsRecent !== null ? "recent" : null;
  const expectationGap = vs3y ?? vsRecent;
  const fragile = fcfYield !== null && fcfYield < DCF_ASSUMPTIONS.minFcfYieldForRanking;

  const fcfMargin = currencyOk && fcf !== null && rev !== null && rev > 0 ? fcf / rev : null;
  const conversion = fcf !== null && ocf !== null && ocf > 0 ? fcf / ocf : null;
  const epsNet = c?.epsRevision ? c.epsRevision.up - c.epsRevision.down : null;

  const checks: ExpectationCheck[] = [
    check("expectation-gap", "前提の成長が実績を上回る", expectationGap, (v) => v > 0.05,
      "割引率 10% で逆算した FCF 成長率が、売上の 3 年平均成長 (無ければ直近 1 年) を 5pt 超上回る",
      "市場が実績より速い成長を前提にしているなら、成長が実績並みに留まるだけで期待が剥がれうる。ただし売上と FCF は同じ速さで伸びるとは限らない (利益率が改善する局面では FCF の方が速い)"),
    check("fcf-negative", "FCF がマイナス", fcf !== null ? fcf : null, (v) => v < 0,
      "直近 12 ヶ月の FCF < 0",
      "事業の継続に外部資金が要る。先行投資型の事業 (データセンター等) では正常な段階でもあり、問題は回収できるかどうか"),
    check("fcf-conversion", "営業 CF が FCF に残らない", conversion, (v) => v < 0.3,
      "FCF ÷ 営業 CF < 30%",
      "設備投資か利払いが営業 CF の大半を使っている。成長投資なら将来の収益で回収される前提が置かれている"),
    check("leverage", "借入が重い", num(f.netDebtToEbitda), (v) => v > 3,
      "純有利子負債 ÷ EBITDA > 3 倍",
      "借り換え条件や金利の悪化に弱い。設備投資を借入で賄う事業では、成長と財務リスクが同時に増える"),
    check("interest-coverage", "利払いの余力が小さい", num(f.interestCoverage), (v) => v < 3,
      "EBIT ÷ 支払利息 < 3 倍",
      "利益が少し落ちるだけで利払いが重くなる。金利上昇局面では特に効く"),
    check("eps-revision", "利益予想が下方修正されている", epsNet, (v) => v < 0,
      "直近の EPS 予想改定で、下方修正したアナリストが上方修正より多い",
      "予想が切り下がっている最中は、株価が期待の後退をまだ織り込み切っていない可能性がある。逆に悪材料出尽くしの場合もある"),
    check("target-dispersion", "アナリストの見方が割れている", num(c?.targetDispersion), (v) => v > 0.5,
      "(目標株価の最高 − 最低) ÷ 平均 > 50%",
      "将来像について合意が無い。どちらの見方が当たるかで値段が大きく変わる"),
    check("short-interest", "空売りが多い", num(f.shortPercentOfFloat), (v) => v > 0.1,
      "空売り残高 ÷ 浮動株 > 10%",
      "弱気の見立てに資金を賭けている参加者が多い。踏み上げの燃料にもなるので、向きは決められない"),
  ];

  const bull: string[] = [];
  const bear: string[] = [];
  if (revG !== null) (revG >= 0.15 ? bull : revG < 0 ? bear : []).push(`直近の売上成長 ${pctText(revG)}`);
  if (fcfMargin !== null) (fcfMargin >= 0.15 ? bull : fcfMargin < 0 ? bear : []).push(`FCF マージン ${pctText(fcfMargin)}`);
  if (num(f.operatingMargin) !== null) {
    const om = f.operatingMargin as number;
    (om >= 0.2 ? bull : om < 0 ? bear : []).push(`営業利益率 ${pctText(om)}`);
  }
  if (num(f.returnOnInvestedCapital) !== null) {
    const roic = f.returnOnInvestedCapital as number;
    (roic >= 0.15 ? bull : roic < 0.05 ? bear : []).push(`ROIC ${pctText(roic)} (実効税率 25% 仮定)`);
  }
  if (epsNet !== null && epsNet !== 0) (epsNet > 0 ? bull : bear).push(`EPS 予想の改定 上方${c!.epsRevision!.up} / 下方${c!.epsRevision!.down}`);
  for (const ch of checks) if (ch.status === "flag" && ch.id !== "eps-revision") bear.push(ch.label);

  const known = checks.filter((x) => x.status !== "unknown");
  return {
    ...base,
    available: implied.length > 0,
    reason,
    fcf: currencyOk ? fcf : null,
    marketCap: mcap,
    fcfYield,
    implied,
    observedGrowth: { revenueGrowth: revG, revenue3yCagr: rev3 },
    expectationGap,
    gaps: { vsRecent, vs3y },
    gapBasis,
    fragile,
    checks,
    flagCount: known.filter((x) => x.status === "flag").length,
    knownCount: known.length,
    bull,
    bear,
  };
}
