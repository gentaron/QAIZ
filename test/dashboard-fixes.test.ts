/**
 * 2026-12-01 のダッシュボード点検で見つかった不具合の回帰テスト。
 * それぞれ「直す前のデータの形」をわざと作り、それで落ちる (= 検出できる) ことを確かめる。
 */
import test from "node:test";
import assert from "node:assert/strict";

import { currencyMismatch, deriveFundamentals, normalizeMinorUnit } from "../src/analytics/fundamentals.ts";
import { analyzeExpectations, DCF_ASSUMPTIONS } from "../src/analytics/expectations.ts";
import { accelReading, invalidationOf, riskReading } from "../src/analytics/outlook.ts";
import { revenueCagr3y } from "../src/datasources/yahoo.ts";
import { isTransientArcgisError } from "../src/physical/sources.ts";
import type { Fundamentals } from "../src/types.ts";

function fund(over: Partial<Fundamentals>): Fundamentals {
  const keys = [
    "marketCap", "enterpriseValue", "sharesOutstanding", "floatShares", "trailingPE", "forwardPE", "pegRatio",
    "priceToBook", "priceToSales", "evToEbitda", "evToSales", "evToFcf", "earningsYield", "fcfYield",
    "dividendYield", "payoutRatio", "buybackYield", "returnOnEquity", "returnOnAssets", "returnOnInvestedCapital",
    "grossMargin", "operatingMargin", "profitMargin", "ebitdaMargin", "debtToEquity", "netDebtToEbitda",
    "currentRatio", "quickRatio", "interestCoverage", "totalCash", "totalDebt", "revenueGrowth", "earningsGrowth",
    "earningsQuarterlyGrowth", "revenue3yCagr", "beta", "shortPercentOfFloat", "heldPercentInstitutions",
    "heldPercentInsiders", "trailingEps", "forwardEps", "bookValuePerShare", "revenuePerShare", "revenueValue",
    "ebitdaValue", "ebitValue", "freeCashflowValue", "operatingCashflowValue", "totalEquityValue", "interestExpenseValue",
  ];
  const f = Object.fromEntries(keys.map((k) => [k, null])) as unknown as Fundamentals;
  return { ...f, symbol: "TEST.L", asOf: "2026-12-01", source: "test", currency: "GBP", priceCurrency: "GBp", fieldSources: {}, ...over };
}

const near = (a: number | null | undefined, b: number, tol = 1e-9) =>
  typeof a === "number" && Math.abs(a - b) <= tol * Math.max(1, Math.abs(b));

/* ---------------- 1. GBp / GBP ---------------- */

// RELX 型: 株価 3,000p、1 株純資産 £0.69、Yahoo の PBR はペンスで割った 4,348 倍
const relx = (over: Partial<Fundamentals> = {}) =>
  fund({
    sharesOutstanding: 1.8e9, marketCap: 1.8e9 * 30, enterpriseValue: 1.8e9 * 30 + 7e9,
    priceToBook: 3000 / 0.69, bookValuePerShare: 0.69, trailingEps: 1.0, trailingPE: 30,
    freeCashflowValue: 2.0e9, evToEbitda: 20, ...over,
  });

test("GBp: Yahoo の PBR (約 100 倍) を使わず、株価/100 ÷ 1 株純資産で作り直す", () => {
  const out = normalizeMinorUnit(relx(), 3000);
  assert.ok(near(out.priceToBook, 30 / 0.69), String(out.priceToBook));
  assert.match(out.fieldSources.priceToBook, /^derived:/);
});

test("GBp: 時価総額が主単位だと検算できたら、GBP と GBP は通貨不一致にしない (FCF 利回りが出る)", () => {
  const before = relx();
  assert.equal(currencyMismatch(before), true, "直す前は GBP≠GBp で止まっていた");
  const out = deriveFundamentals(normalizeMinorUnit(before, 3000));
  assert.equal(out.valueCurrency, "GBP");
  assert.equal(currencyMismatch(out), false);
  assert.ok(near(out.fcfYield, 2.0e9 / (1.8e9 * 30)), String(out.fcfYield));
  assert.ok(out.marketCap === before.marketCap, "主単位なら時価総額は触らない");
});

test("GBp: 時価総額がペンスで来ていたら 100 で割り、EV も揃え、Yahoo の EV 倍率は捨てる", () => {
  const out = normalizeMinorUnit(relx({ marketCap: 1.8e9 * 3000, enterpriseValue: 1.8e9 * 3000 + 7e11 }), 3000);
  assert.ok(near(out.marketCap, 1.8e9 * 30));
  assert.ok(near(out.enterpriseValue, 1.8e9 * 30 + 7e9));
  assert.equal(out.evToEbitda, null);
  assert.equal(out.valueCurrency, "GBP");
});

test("GBp: 時価総額÷株数が株価とも株価/100 とも合わない (壊れたデータ) なら単位を決めない", () => {
  const out = normalizeMinorUnit(relx({ marketCap: 1.8e9 * 7 }), 3000);
  assert.equal(out.valueCurrency, undefined);
  assert.equal(currencyMismatch(out), true, "単位不明のまま派生指標を止める");
  const derived = deriveFundamentals(out);
  assert.equal(derived.fcfYield, null);
});

test("GBp: 株数が無ければ検算できないので、単位を仮定しない", () => {
  const out = normalizeMinorUnit(relx({ sharesOutstanding: null }), 3000);
  assert.equal(out.valueCurrency, undefined);
  assert.match(out.fieldSources.marketCap, /単位未検算/);
});

test("GBp: 決算が USD (シェル型) なら PBR は作り直せないので null にする (142 倍を残さない)", () => {
  const out = normalizeMinorUnit(relx({ currency: "USD", priceToBook: 142 }), 3736.5);
  assert.equal(out.priceToBook, null);
  assert.match(out.fieldSources.priceToBook, /^skipped:/);
  assert.equal(currencyMismatch(out), true, "GBP と USD はやはり不一致");
});

test("GBp: PER は約 100 倍ずれていたときだけ直し、正しい値は触らない", () => {
  const bad = normalizeMinorUnit(relx({ trailingPE: 3000 }), 3000);
  assert.ok(near(bad.trailingPE, 30));
  const ok = normalizeMinorUnit(relx({ trailingPE: 30.5 }), 3000);
  assert.equal(ok.trailingPE, 30.5);
});

test("GBp 以外の銘柄は何も変えない", () => {
  const f = fund({ priceCurrency: "USD", currency: "USD", priceToBook: 5 });
  assert.equal(normalizeMinorUnit(f, 100), f);
});

/* ---------------- 2. 売上 3 年 CAGR ---------------- */

const Y = 365.25 * 86400;
const row = (yearsAgo: number, rev: number) => ({ endDate: { raw: 1.79e9 - yearsAgo * Y }, totalRevenue: { raw: rev } });

test("3 年 CAGR: 応答の順序に依らず決算日で並べて計算する", () => {
  const r = revenueCagr3y([row(3, 100), row(0, 133.1), row(1, 121), row(2, 110)]);
  assert.ok(near(r.value, 0.1, 1e-6), String(r.value));
});

test("3 年 CAGR: 隣の年と 3 倍超ずれる行 (桁ずれ・部分期) があれば値を作らない — ニトリ +205% 型", () => {
  // 3 年で 28 倍 = 年 205%。古い年だけ 1/28 の単位で来ている形
  const r = revenueCagr3y([row(0, 900), row(1, 880), row(2, 860), row(3, 32)]);
  assert.equal(r.value, null);
  assert.match(r.source, /^skipped:/);
});

test("3 年 CAGR: 間隔が 3 年でない (四半期混入・欠けた年) なら作らない", () => {
  assert.equal(revenueCagr3y([row(0, 100), row(0.25, 99), row(0.5, 98), row(0.75, 97)]).value, null);
  assert.equal(revenueCagr3y([row(0, 100), row(1, 90), row(2, 80), row(5, 70)]).value, null);
  assert.equal(revenueCagr3y([row(0, 100), row(1, 90), row(2, 80)]).value, null);
});

/* ---------------- 3. 期待ギャップ ---------------- */

test("期待ギャップ: 直近と 3 年平均の高い方ではなく、3 年平均を基準にする (両方の差も返す)", () => {
  const f = fund({ currency: "USD", priceCurrency: "USD", freeCashflowValue: 1e9, marketCap: 40e9, revenueGrowth: 0.5, revenue3yCagr: 0.05 });
  const e = analyzeExpectations(f, null, "USD");
  const g10 = e.implied.find((x) => x.discountRate === 0.1)!.growth!;
  assert.equal(e.gapBasis, "3y");
  assert.ok(near(e.expectationGap, g10 - 0.05));
  assert.ok(near(e.gaps.vsRecent, g10 - 0.5));
  // 直す前の式 (max) なら g10 − 0.5 になっていた
  assert.ok(!near(e.expectationGap, g10 - 0.5));
});

test("期待ギャップ: 3 年平均が無ければ直近で代用し、その旨を返す", () => {
  const f = fund({ currency: "USD", priceCurrency: "USD", freeCashflowValue: 1e9, marketCap: 40e9, revenueGrowth: 0.08 });
  const e = analyzeExpectations(f, null, "USD");
  assert.equal(e.gapBasis, "recent");
  assert.equal(e.gaps.vs3y, null);
});

test("期待ギャップ: FCF 利回りが閾値未満なら fragile (順位に入れない)", () => {
  const thin = analyzeExpectations(fund({ currency: "USD", priceCurrency: "USD", freeCashflowValue: 1e9, marketCap: 1e12, revenueGrowth: 0.1 }), null, "USD");
  assert.ok(thin.fcfYield! < DCF_ASSUMPTIONS.minFcfYieldForRanking);
  assert.equal(thin.fragile, true);
  const thick = analyzeExpectations(fund({ currency: "USD", priceCurrency: "USD", freeCashflowValue: 1e9, marketCap: 40e9, revenueGrowth: 0.1 }), null, "USD");
  assert.equal(thick.fragile, false);
});

test("期待の検証: GBp の英国株も、時価総額を検算できれば逆算できる", () => {
  const f = deriveFundamentals(normalizeMinorUnit(relx(), 3000));
  const e = analyzeExpectations(f, null, "GBp");
  assert.equal(e.available, true, String(e.reason));
});

/* ---------------- 4. 否定条件の照合 ---------------- */

const cell = (last: number, sma200: number, rsRatio: number | null, proxy = true) => ({
  agg: { proxySymbol: proxy ? "AGG" : null, region: "US" },
  proxy: proxy ? { technicals: { ma: { sma200 } }, price: { last, currency: "USD" } } : null,
  rsRatio,
  excess3m: -0.02,
  deviation200: last / sma200 - 1,
}) as unknown as Parameters<typeof invalidationOf>[0];

test("否定条件: 強気の見立てで既に 200 日線を割っていれば成立と判定する (AGG 96.20 < 96.39)", () => {
  const r = invalidationOf(cell(96.2, 96.39, 101), "up");
  assert.equal(r.invalidated, true);
  assert.match(r.invalidatedBy.join(), /200日線/);
  assert.match(r.invalidation, /無効/);
});

test("否定条件: 条件を満たしていなければ成立にしない", () => {
  assert.equal(invalidationOf(cell(100, 96, 101), "up").invalidated, false);
  assert.equal(invalidationOf(cell(100, 96, 99), "up").invalidated, true, "RS < 100 でも成立");
});

test("否定条件: 弱気は「上抜け かつ RS 回復」の両方で初めて成立 (RS 不明なら成立にしない)", () => {
  assert.equal(invalidationOf(cell(100, 96, 101), "down").invalidated, true);
  assert.equal(invalidationOf(cell(100, 96, 99), "down").invalidated, false);
  assert.equal(invalidationOf(cell(100, 96, null), "down").invalidated, false);
});

test("否定条件: 代表 ETF が無いセルは 3 ヶ月超過リターンの符号で照合する", () => {
  assert.equal(invalidationOf(cell(0, 0, null, false), "up").invalidated, true);
  assert.equal(invalidationOf(cell(0, 0, null, false), "down").invalidated, false);
});

/* ---------------- 5. 加速・リスクの文言 ---------------- */

test("加速の文言: 向きは RSモメンタムの値 (100 が境) で決め、地域内順位とは分ける", () => {
  // XLE と日本の金融: 同じ 95.5 なのに地域内順位で流入/流出が割れていた
  const a = accelReading({ rsMomentum: 95.5, excessAccel: -0.01, rotation: null }, 0.8);
  const b = accelReading({ rsMomentum: 95.5, excessAccel: -0.01, rotation: null }, -0.8);
  assert.match(a, /流出方向/);
  assert.match(b, /流出方向/);
  assert.match(a, /地域内では上位/);
  // EXH1.DE: 102.0 (先行) なのに流出になっていた
  assert.match(accelReading({ rsMomentum: 102, excessAccel: 0.01, rotation: null }, -0.3), /流入方向/);
});

test("加速の文言: RSモメンタムが空欄なら、値のある超過の加速から向きを書き、空欄であることを明示する", () => {
  const s = accelReading({ rsMomentum: null, excessAccel: -0.02, rotation: null }, 0.5);
  assert.match(s, /未計算/);
  assert.match(s, /流出方向/);
});

test("リスクの文言: ボラ比 1.30・DD −11.1% は、地域内で相対的にましでも「落ち着いている」と書かない", () => {
  const s = riskReading({ volRatio: 1.3, currentDrawdown: -0.111 }, 0.6);
  assert.doesNotMatch(s, /落ち着いている/);
  assert.match(s, /拡大方向/);
  assert.match(riskReading({ volRatio: 0.8, currentDrawdown: -0.02 }, -0.4), /落ち着いている/);
  assert.match(riskReading({ volRatio: 1.0, currentDrawdown: -0.07 }, 0.1), /平常域/);
});

/* ---------------- 6. PortWatch ---------------- */

test("PortWatch: ArcGIS の一時的な Invalid URL だけを再試行の対象にする", () => {
  assert.equal(isTransientArcgisError({ error: { code: 400, message: "Invalid URL", details: ["Invalid URL"] } }), true);
  assert.equal(isTransientArcgisError({ error: { code: 400, message: "Invalid query parameters" } }), false);
  assert.equal(isTransientArcgisError({ features: [] }), false);
});

/* ---------------- ZERO-011: 保存済みファンダの移行 ---------------- */

import { migrateStoredFundamentals, UNIT_NORMALIZATION } from "../src/analytics/fundamentals.ts";
import { readFileSync } from "node:fs";

// GSK.L 型: 株価 1,500p、GBP 決算、1 株純資産 £3.69。Yahoo の PBR はペンスで割った 406 倍のまま保存されている
const gskStored = () => fund({
  sharesOutstanding: 4.0e9, marketCap: 4.0e9 * 15, bookValuePerShare: 3.69, priceToBook: 1500 / 3.69,
  freeCashflowValue: 3.0e9, fieldSources: { priceToBook: "yahoo:defaultKeyStatistics" },
});

test("ZERO-011: 修正前に保存された GBp 銘柄の PBR を、株価と 1 株純資産から作り直す", () => {
  const out = migrateStoredFundamentals(gskStored(), { last: 1500, currency: "GBp" });
  assert.ok(near(out.priceToBook, 15 / 3.69), String(out.priceToBook));
  assert.equal(out.unitNormalization, UNIT_NORMALIZATION);
  assert.equal(out.valueCurrency, "GBP");
  assert.ok(near(out.fcfYield, 3.0e9 / (4.0e9 * 15)), "検算できた銘柄は FCF 利回りも計算される");
});

test("ZERO-011: 移行は 1 回だけ (目印があれば何もしない)。2 回当てても値は変わらない", () => {
  const once = migrateStoredFundamentals(gskStored(), { last: 1500, currency: "GBp" });
  const twice = migrateStoredFundamentals(once, { last: 1600, currency: "GBp" });
  assert.equal(twice, once, "目印があるのに作り直した");
  // 目印を外して強制的にもう一度当てても、PBR を 100 で割り直したりはしない (冪等)
  const forced = migrateStoredFundamentals({ ...once, unitNormalization: undefined }, { last: 1500, currency: "GBp" });
  assert.ok(near(forced.priceToBook, once.priceToBook!));
  assert.ok(near(forced.marketCap, once.marketCap!), "時価総額を二重に 100 で割った");
});

test("ZERO-011: priceCurrency の無い古い記録は、取得元が返した価格系列の通貨で判断する", () => {
  const old = gskStored();
  delete old.priceCurrency;
  const out = migrateStoredFundamentals(old, { last: 1500, currency: "GBp" });
  assert.ok(near(out.priceToBook, 15 / 3.69));
  // 価格系列の通貨も分からなければ、仮定せずに触らない
  const unknown = migrateStoredFundamentals(old, { last: 1500, currency: null });
  assert.equal(unknown, old);
});

test("ZERO-011: EUR 決算 (ULVR.L 型)・USD 決算 (BP.L 型) は作り直せないので、100 倍の値を残さず null にする", () => {
  for (const ccy of ["EUR", "USD"]) {
    const out = migrateStoredFundamentals({ ...gskStored(), currency: ccy, priceToBook: 790.25 }, { last: 1500, currency: "GBp" });
    assert.equal(out.priceToBook, null, ccy);
    assert.match(out.fieldSources.priceToBook, /^skipped:/);
  }
});

test("ZERO-011: 補助単位でない銘柄には何もしない (目印も付けない)", () => {
  const us = fund({ priceCurrency: "USD", currency: "USD", priceToBook: 0.0011 });
  assert.equal(migrateStoredFundamentals(us, { last: 480, currency: "USD" }), us);
});

test("ZERO-011: 移行は古い式で作った派生値 (益利回り・自己資本) も作り直す", () => {
  // 100 倍の PER (1500) と、そこから作った益利回り (1/1500) が保存されている形
  const old = fund({
    ...gskStored(), trailingEps: 1.0, trailingPE: 1500, earningsYield: 1 / 1500, totalEquityValue: 1,
    fieldSources: { priceToBook: "yahoo:defaultKeyStatistics", earningsYield: "derived:1/PER", totalEquityValue: "derived:時価総額/PBR" },
  });
  const out = migrateStoredFundamentals(old, { last: 1500, currency: "GBp" });
  assert.ok(near(out.trailingPE, 15), String(out.trailingPE));
  assert.ok(near(out.earningsYield, 1 / 15), `益利回りが古い PER のまま: ${out.earningsYield}`);
  assert.ok(near(out.totalEquityValue, (4.0e9 * 15) / (15 / 3.69)), `自己資本が古いまま: ${out.totalEquityValue}`);
});

test("ZERO-011: 時価総額の単位を検算できなかった記録には目印を付けず、次の回に再挑戦する", () => {
  // 株価が保存時から大きく動いた (1500p → 3000p) ので、時価総額 ÷ 株数 が株価と合わない
  const out = migrateStoredFundamentals(gskStored(), { last: 3000, currency: "GBp" });
  assert.equal(out.unitNormalization, undefined);
  assert.equal(out.valueCurrency, undefined);
});

/* ---------------- ZERO-012: 定義域外の PBR は順位に入らない ---------------- */

import { buildScorecards, VALUATION_METRICS } from "../src/analytics/fundamentals.ts";

test("ZERO-012: PBR 0.0011 倍 (BRK-B 型) は欠損として扱い、割安の根拠にしない", () => {
  const peers = Array.from({ length: 8 }, (_, i) => ({
    symbol: `P${i}`, fundamentals: fund({ priceCurrency: "USD", currency: "USD", priceToBook: 1 + i, trailingPE: 10 + i, forwardPE: 10 + i }), consensus: null,
  }));
  peers.push({ symbol: "BRK-B", fundamentals: fund({ priceCurrency: "USD", currency: "USD", priceToBook: 0.0011, trailingPE: 12, forwardPE: 12 }), consensus: null });
  const cards = buildScorecards(peers, VALUATION_METRICS);
  const pb = cards.get("BRK-B")!.metrics.find((m) => m.key === "priceToBook")!;
  assert.equal(pb.value, null, "定義域外の PBR がスコアに入った");
});

test("ZERO-011 (再検証): #97 以降に直した PER を、移行で消さない", () => {
  // #97 以降・目印導入前に取得: PER は既に作り直してあり、出所は derived:
  const afterFix = fund({
    ...gskStored(), trailingEps: 1.0, forwardEps: 1.1, trailingPE: 15, forwardPE: 15 / 1.1, earningsYield: 1 / 15,
    fieldSources: {
      priceToBook: "yahoo:defaultKeyStatistics",
      trailingPE: "derived:株価(GBp→GBP)/EPS (Yahoo 値が100倍ずれていた)",
      forwardPE: "derived:株価(GBp→GBP)/EPS (Yahoo 値が100倍ずれていた)",
      earningsYield: "derived:1/PER",
    },
  });
  const out = migrateStoredFundamentals(afterFix, { last: 1500, currency: "GBp" });
  assert.equal(out.trailingPE, 15, "直した PER が消えた");
  assert.ok(near(out.forwardPE, 15 / 1.1));
  assert.ok(near(out.earningsYield, 1 / 15), "PER から益利回りを作り直せていない");
});

test("ZERO-011 (再検証): 単位を検算できない記録に何度当てても、PER は残り、出所の文字列は伸びない", () => {
  let f = fund({
    ...gskStored(), sharesOutstanding: null, trailingEps: 1.0, trailingPE: 15,
    fieldSources: { marketCap: "yahoo:summaryDetail", trailingPE: "derived:株価(GBp→GBP)/EPS (Yahoo 値が100倍ずれていた)" },
  });
  const lengths: number[] = [];
  for (let i = 0; i < 4; i++) {
    f = migrateStoredFundamentals(f, { last: 1500, currency: "GBp" });
    lengths.push(f.fieldSources.marketCap.length);
    assert.equal(f.trailingPE, 15, `${i + 1} 回目で PER が消えた`);
    assert.equal(f.unitNormalization, undefined, "検算できないのに目印を付けた");
  }
  assert.equal(new Set(lengths).size, 1, `出所の文字列が伸びた: ${lengths.join(", ")}`);
});
