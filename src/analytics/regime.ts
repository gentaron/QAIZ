import type { Breadth, InstrumentRecord, Regime, RegionId, RegionalTrend } from "../types.ts";
import { isNum, round } from "./stats.ts";

/**
 * 相場レジーム判定。
 *
 * 単一指標でレジームを名乗らない。トレンド (指数と移動平均)、
 * ボラティリティ (VIX の水準と自分の 1 年レンジ内位置)、リスク選好
 * (信用スプレッド代理・銅金レシオ・小型/大型) の 3 軸を別々に判定し、
 * それぞれの根拠を evidence に残す。
 *
 * 判定は「今どういう地形にいるか」の記述であって、予測ではない。
 * playbook もその地形で外しにくい戦術に限定している。
 *
 * 対象市場を混ぜない: トレンドは S&P500 と **米国個別株の幅** だけで決める。
 * 以前は世界全体 (ETF 込み) の幅を米国のトレンドに混ぜていた。他地域は
 * computeRegionalTrends が、その地域の指数とその地域の幅で別に判定する。
 *
 * evidence の読み (reading) は、スコアに使った閾値と同じ条件から作る。
 * 判定が中立なのに文章だけ「信用不安」と書く、といった食い違いを作らない。
 */

interface Ctx {
  get(symbol: string): InstrumentRecord | undefined;
}

function spread(a: number | null | undefined, b: number | null | undefined): number | null {
  return isNum(a) && isNum(b) ? a - b : null;
}

/** トレンド加点の最大値 (200日線 1 + クロス 0.7 + ADX 0.4 + 幅 0.6) */
const TREND_SCORE_MAX = 2.7;

type Ev = Regime["evidence"];

/**
 * 1 つの指数についてトレンドの向きと判定強度を出す。
 * 幅 (breadth) はその指数と同じ市場のものだけを渡すこと。
 */
function trendAxis(
  bench: InstrumentRecord,
  benchName: string,
  breadth: Breadth | null,
  breadthName: string,
  evidence: Ev
): { trend: Regime["trend"]; strength: number } {
  let score = 0;
  const above200 = bench.technicals.ma.above.sma200;
  if (above200 !== null) {
    score += above200 ? 1 : -1;
    evidence.push({
      name: `${benchName} 対 200日線`,
      value: bench.technicals.ma.deviation200,
      reading: above200 ? "200日線の上 (上昇基調)" : "200日線の下 (下降基調)",
    });
  }
  if (bench.technicals.ma.cross !== "none") {
    score += bench.technicals.ma.cross === "golden" ? 0.7 : -0.7;
    evidence.push({
      name: `${benchName} 50日線 / 200日線`,
      value: null,
      reading: bench.technicals.ma.cross === "golden" ? "ゴールデンクロス" : "デッドクロス",
    });
  }
  const adx = bench.technicals.adx;
  if (adx) {
    evidence.push({
      name: `${benchName} ADX(14)`,
      value: adx.adx,
      reading:
        adx.regime === "trending"
          ? `トレンド継続中 (方向: ${adx.direction === "up" ? "上" : "下"})`
          : adx.regime === "ranging"
            ? "方向感なし (レンジ)"
            : "移行期",
    });
    if (adx.regime === "ranging") score *= 0.5;
    else score += adx.direction === "up" ? 0.4 : -0.4;
  }
  if (breadth && isNum(breadth.pctAbove200dma) && breadth.evaluated200 >= 3) {
    const p = breadth.pctAbove200dma;
    score += p >= 60 ? 0.6 : p <= 40 ? -0.6 : 0;
    evidence.push({
      name: `${breadthName}の 200日線超え比率`,
      value: p,
      reading:
        `${p.toFixed(0)}% (判定できた ${breadth.evaluated200} / 対象 ${breadth.count} 銘柄) — ` +
        `上昇の裾野は${p >= 60 ? "広い" : p <= 40 ? "狭い" : "まちまち"}`,
    });
  }
  return {
    trend: score >= 1 ? "bull" : score <= -1 ? "bear" : "range",
    strength: round(Math.min(1, Math.abs(score) / TREND_SCORE_MAX), 2)!,
  };
}

/** 閾値と同じ条件から 3 値の読みを作る (判定と文章を食い違わせない) */
function threeWay(x: number, hi: number, lo: number, up: string, down: string, flat: string): string {
  return x > hi ? up : x < lo ? down : flat;
}

/**
 * 地域ごとのトレンド。その地域の指数と、その地域の個別株の幅だけを使う。
 * ボラティリティとリスク選好は米ドル建ての世界指標なので、ここでは判定しない。
 */
export function computeRegionalTrends(
  records: Record<string, InstrumentRecord>,
  regions: { region: RegionId; nameJa: string; benchmark: string; breadth: Breadth | null }[]
): RegionalTrend[] {
  const out: RegionalTrend[] = [];
  for (const r of regions) {
    const bench = records[r.benchmark];
    if (!bench) continue;
    const evidence: Ev = [];
    const axis = trendAxis(bench, bench.instrument.nameJa, r.breadth, `${r.nameJa}個別株`, evidence);
    out.push({
      region: r.region,
      nameJa: r.nameJa,
      benchmark: r.benchmark,
      trend: axis.trend,
      strength: axis.strength,
      breadthEvaluated: r.breadth && isNum(r.breadth.pctAbove200dma) ? r.breadth.evaluated200 : null,
      evidence,
    });
  }
  return out;
}

/**
 * @param usBreadth 米国個別株の幅。世界全体の幅を渡してはいけない
 * @param regional  computeRegionalTrends の結果 (そのまま載せるだけ)
 */
export function computeRegime(
  records: Record<string, InstrumentRecord>,
  usBreadth: Breadth | null,
  regional: RegionalTrend[] = []
): Regime | null {
  const ctx: Ctx = { get: (s) => records[s] };
  const spx = ctx.get("^GSPC");
  if (!spx) return null;

  const evidence: Regime["evidence"] = [];
  const breadth = usBreadth;

  /* --- トレンド --- */
  const axis = trendAxis(spx, "S&P500", breadth, "米国個別株", evidence);
  const trend = axis.trend;
  const trendStrength = axis.strength;

  /* --- ボラティリティ --- */
  let volatility: Regime["volatility"] = "normal";
  const vix = ctx.get("^VIX");
  if (vix) {
    const level = vix.price.last;
    const pos = vix.price.rangePosition52w;
    volatility =
      level >= 30 ? "stress" : level >= 20 ? "elevated" : level <= 14 ? "low" : "normal";
    evidence.push({
      name: "VIX",
      value: level,
      reading: `${level.toFixed(1)} (52週レンジ内 ${isNum(pos) ? (pos * 100).toFixed(0) : "?"}%) — ${
        volatility === "stress"
          ? "ストレス"
          : volatility === "elevated"
            ? "警戒水準"
            : volatility === "low"
              ? "低位安定"
              : "平常"
      }`,
    });
  } else {
    const v = spx.risk.volRatio;
    if (isNum(v)) {
      volatility = v >= 1.6 ? "stress" : v >= 1.2 ? "elevated" : v <= 0.8 ? "low" : "normal";
      evidence.push({
        name: "S&P500 ボラ比 (20日/252日)",
        value: v,
        reading: `${v.toFixed(2)} — VIX が取れなかったため実現ボラで代用`,
      });
    }
  }

  /* --- リスク選好 --- */
  let riskScore = 0;
  const hyg = ctx.get("HYG");
  const lqd = ctx.get("LQD");
  const creditSpread = spread(hyg?.price.r3m, lqd?.price.r3m);
  if (creditSpread !== null) {
    riskScore += creditSpread > 0.005 ? 1 : creditSpread < -0.005 ? -1 : 0;
    // HYG と LQD は金利感応度 (デュレーション) も違う。これは債券 ETF 同士の
    // リターン差であって、信用スプレッド (OAS) そのものではない。
    evidence.push({
      name: "HY 対 IG の相対パフォーマンス (HYG − LQD, 3ヶ月リターン差)",
      value: round(creditSpread, 4),
      reading: `${(creditSpread * 100).toFixed(2)}pt — ${threeWay(
        creditSpread, 0.005, -0.005,
        "ハイイールドが投資適格に優位 (リスク選好)",
        "ハイイールドが投資適格に劣後 (信用への警戒)",
        "差は小さい (中立)"
      )}。信用スプレッドそのものではない`,
    });
  }
  const copper = ctx.get("HG=F");
  const gold = ctx.get("GC=F");
  const cg = spread(copper?.price.r3m, gold?.price.r3m);
  if (cg !== null) {
    riskScore += cg > 0.02 ? 1 : cg < -0.02 ? -1 : 0;
    evidence.push({
      name: "銅 / 金 (3ヶ月リターン差)",
      value: round(cg, 4),
      reading: `${(cg * 100).toFixed(1)}pt — ${threeWay(
        cg, 0.02, -0.02,
        "実需 (銅) が退避 (金) に勝っている",
        "実需 (銅) が退避 (金) に負けている",
        "差は小さい (中立)"
      )}`,
    });
  }
  const rut = ctx.get("^RUT");
  const smallLarge = spread(rut?.price.r3m, spx.price.r3m);
  if (smallLarge !== null) {
    riskScore += smallLarge > 0.01 ? 0.7 : smallLarge < -0.01 ? -0.7 : 0;
    evidence.push({
      name: "小型 / 大型 (ラッセル2000 − S&P500, 3ヶ月)",
      value: round(smallLarge, 4),
      reading: `${(smallLarge * 100).toFixed(1)}pt — ${threeWay(
        smallLarge, 0.01, -0.01, "小型株が優位", "小型株が劣後", "差は小さい (中立)"
      )}`,
    });
  }
  const tnx = ctx.get("^TNX");
  if (tnx) {
    evidence.push({
      name: "米10年金利",
      value: tnx.price.last,
      reading: isNum(tnx.price.r1m)
        ? `${tnx.price.last.toFixed(2)}% (1ヶ月 ${(tnx.price.r1m * 100).toFixed(1)}%) — 金利は${
            tnx.price.r1m > 0 ? "上昇" : tnx.price.r1m < 0 ? "低下" : "横ばい"
          }方向`
        : `${tnx.price.last.toFixed(2)}% — 1ヶ月の変化は算出できない`,
    });
  }
  const dxy = ctx.get("DX-Y.NYB");
  if (dxy && isNum(dxy.price.r3m)) {
    riskScore += dxy.price.r3m! > 0.03 ? -0.5 : dxy.price.r3m! < -0.03 ? 0.5 : 0;
    evidence.push({
      name: "ドル指数 (3ヶ月)",
      value: round(dxy.price.r3m, 4),
      reading: `${(dxy.price.r3m! * 100).toFixed(1)}% — ${threeWay(
        dxy.price.r3m!, 0.03, -0.03,
        "ドル高 (新興国・商品に逆風)",
        "ドル安 (リスク資産に追い風)",
        "ドルはほぼ横ばい (中立)"
      )}`,
    });
  }

  const riskAppetite: Regime["riskAppetite"] =
    riskScore >= 1 ? "risk-on" : riskScore <= -1 ? "risk-off" : "neutral";

  /* --- プレイブック --- */
  const playbook: string[] = [];
  if (trend === "bull" && riskAppetite === "risk-on") {
    playbook.push("順張りが機能しやすい地形。モメンタム上位・200日線上の銘柄を軸に。");
    playbook.push("バリュエーションの割高さは短期では効きにくい。撤退ルールを価格 (移動平均割れ) で持つ。");
  } else if (trend === "bull" && riskAppetite !== "risk-on") {
    // 「裾野が弱い」と書けるのは、実際に幅を測ってそうだったときだけ。
    const p200 = breadth && isNum(breadth.pctAbove200dma) ? breadth.pctAbove200dma : null;
    playbook.push(
      p200 !== null && p200 < 50
        ? `指数は上だが裾野が弱い (米国個別株の 200日線超えは ${p200.toFixed(0)}%)。クオリティ (高ROE・低負債) に寄せ、低流動性の小型は避ける。`
        : "指数は上だが、リスク選好の指標 (HY/IG・銅/金・小型/大型・ドル) は揃っていない。クオリティ (高ROE・低負債) に寄せ、低流動性の小型は避ける。"
    );
  } else if (trend === "bear") {
    playbook.push("下降基調。押し目買いより戻り売られの確認を優先。現金比率が最大のポジション。");
    playbook.push("低ボラ・ディフェンシブ (生活必需品/公益/ヘルスケア) の相対優位が出やすい。");
  } else {
    playbook.push("レンジ地形。ブレイクアウトは騙されやすい。支持帯・抵抗帯での逆張りが相対的に有利。");
  }
  if (volatility === "stress") {
    playbook.push("ボラがストレス水準。ポジションサイズを ATR 基準で機械的に縮小する局面。");
  } else if (volatility === "low") {
    playbook.push("低ボラ環境。ボリンジャーのスクイーズ銘柄は放れの初動を取りやすい。");
  }
  if (breadth && (breadth.label === "narrow-rally" || breadth.label === "narrow-selloff")) {
    playbook.push("上昇/下落が一部銘柄に偏っている。指数の見た目より個別のばらつきが大きい。");
  }

  return {
    asOf: new Date().toISOString(),
    trend,
    trendStrength,
    trendConfidence: trendStrength,
    scope: {
      trend: "米国 (S&P500 と米国個別株の幅)",
      volatility: "米国 (VIX)",
      riskAppetite: "米ドル建ての世界指標 (HY/IG・銅/金・小型/大型・ドル指数)",
    },
    regional,
    volatility,
    riskAppetite,
    evidence,
    playbook,
  };
}
