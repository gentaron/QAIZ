import test from "node:test";
import assert from "node:assert/strict";
import { analyzeExpectations, impliedGrowth, presentValue, DCF_ASSUMPTIONS } from "../src/analytics/expectations.ts";
import type { Fundamentals } from "../src/types.ts";

/** すべて null の Fundamentals。テストごとに必要な値だけ入れる */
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
  return { ...f, symbol: "TEST", asOf: "2026-11-15", source: "test", currency: "USD", fieldSources: {}, ...over };
}

test("逆算: 既知の成長率で作った価値から、同じ成長率が戻る", () => {
  for (const g of [-0.1, 0, 0.07, 0.25]) {
    const v = presentValue(100, g, 0.1, 10, 0.025);
    const r = impliedGrowth(100, v, 0.1);
    assert.ok(r.growth !== null && Math.abs(r.growth - g) < 1e-6, `g=${g} → ${r.growth}`);
  }
});

test("逆算: 価値は成長率について単調増加 (二分法の前提)", () => {
  let prev = -Infinity;
  for (let g = -0.5; g <= 1.0; g += 0.05) {
    const v = presentValue(100, g, 0.1, 10, 0.025);
    assert.ok(v > prev);
    prev = v;
  }
});

test("逆算: 範囲外は数字を作らず、向きだけ返す", () => {
  const huge = impliedGrowth(1, 1e12, 0.1);
  assert.equal(huge.growth, null);
  assert.equal(huge.beyond, "above");
  const tiny = impliedGrowth(1e9, 1, 0.1);
  assert.equal(tiny.growth, null);
  assert.equal(tiny.beyond, "below");
});

test("逆算: 割引率が高いほど、同じ値段に要る成長は高い", () => {
  const f = fund({ freeCashflowValue: 1e9, marketCap: 40e9 });
  const res = analyzeExpectations(f, null, "USD");
  assert.ok(res.available);
  const gs = res.implied.map((x) => x.growth as number);
  assert.equal(gs.length, DCF_ASSUMPTIONS.discountRates.length);
  assert.ok(gs[0] < gs[1] && gs[1] < gs[2], JSON.stringify(gs));
});

test("FCF が 0 以下なら逆算しない (0 を成長率として出さない)", () => {
  for (const fcf of [0, -5e8]) {
    const res = analyzeExpectations(fund({ freeCashflowValue: fcf, marketCap: 40e9 }), null, "USD");
    assert.equal(res.available, false);
    assert.deepEqual(res.implied, []);
    assert.match(res.reason ?? "", /FCF が 0 以下/);
  }
});

test("決算通貨と取引通貨が違えば FCF を使わない (ADR の単位ずれを防ぐ)", () => {
  // 台湾ドル建ての FCF を米ドルの時価総額で割ると、利回りが 30 倍前後に化ける
  const res = analyzeExpectations(fund({ currency: "TWD", freeCashflowValue: 1e12, marketCap: 1e12 }), null, "USD");
  assert.equal(res.available, false);
  assert.equal(res.fcfYield, null);
  assert.equal(res.fcf, null);
  assert.match(res.reason ?? "", /TWD.*USD/);
});

test("データが無いチェックは unknown。clear (問題なし) と混ぜない", () => {
  const res = analyzeExpectations(fund({}), null, "USD");
  assert.ok(res.checks.length > 0);
  for (const c of res.checks) assert.equal(c.status, "unknown", c.id);
  assert.equal(res.knownCount, 0);
  assert.equal(res.flagCount, 0);
});

test("否定材料が出ていれば flag になり、弱気側の観測に並ぶ", () => {
  const res = analyzeExpectations(
    fund({ freeCashflowValue: -1e9, operatingCashflowValue: 2e9, revenueValue: 1e10, netDebtToEbitda: 5, interestCoverage: 1.5, revenueGrowth: 1.68, marketCap: 5e10 }),
    null,
    "USD"
  );
  const flagged = res.checks.filter((c) => c.status === "flag").map((c) => c.id).sort();
  assert.deepEqual(flagged, ["fcf-conversion", "fcf-negative", "interest-coverage", "leverage"]);
  // 同じデータから強気の観測 (売上の急成長) も出る。片方だけに寄せない
  assert.ok(res.bull.some((s) => s.includes("売上成長")));
  assert.ok(res.bear.some((s) => s.includes("FCF マージン")));
});

test("期待ギャップ: 実績成長より高い成長を前提にした値段なら正になる", () => {
  // FCF 利回り 1% (PER 100 倍相当) で売上成長 5% → 要求成長は実績を大きく上回るはず
  const res = analyzeExpectations(fund({ freeCashflowValue: 1e9, marketCap: 1e11, revenueGrowth: 0.05 }), null, "USD");
  assert.ok(res.expectationGap !== null && res.expectationGap > 0.05, String(res.expectationGap));
  assert.equal(res.checks.find((c) => c.id === "expectation-gap")?.status, "flag");
});
