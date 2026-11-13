import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_SHARDS,
  INDUSTRY_GROUPS,
  SECTOR_META,
  UNIVERSE,
  autoShardCount,
  expectedGicsSector,
  fetchCost,
  maxShardCost,
  priceBudgetPerRun,
  sectorCells,
  shardUniverse,
} from "../src/config/index.ts";
import { buildSectorAggregates } from "../src/analytics/aggregate.ts";
import { analyzeInstrument, currencyMatches } from "../src/pipeline.ts";
import type { Instrument, InstrumentRecord, Series } from "../src/types.ts";
import { bars, trending, walk } from "./helpers.ts";

/* ------------------------------------------------------------------ */
/* 規模                                                                */
/* ------------------------------------------------------------------ */

test("ユニバース: 個別株・ETF・マクロを合わせて 800 銘柄を超える", () => {
  assert.ok(UNIVERSE.length >= 800, `ユニバース ${UNIVERSE.length}`);
  const etfs = UNIVERSE.filter((i) => i.assetClass === "etf").length;
  const eq = UNIVERSE.filter((i) => i.assetClass === "equity").length;
  assert.ok(etfs >= 150, `ETF ${etfs}`);
  assert.ok(eq >= 500, `個別株 ${eq}`);
});

/* ------------------------------------------------------------------ */
/* GICS 風分類の整合                                                   */
/* ------------------------------------------------------------------ */

test("分類: 個別株はすべて産業グループを持ち、GICS セクターが QAIZ セクターと整合する", () => {
  for (const i of UNIVERSE.filter((x) => x.assetClass === "equity")) {
    assert.ok(i.industry, `${i.symbol} に industry が無い`);
    const g = INDUSTRY_GROUPS[i.industry!];
    assert.ok(g, `${i.symbol}: 未定義の産業グループ ${i.industry}`);
    assert.equal(
      g.gicsSector,
      expectedGicsSector(i.sector),
      `${i.symbol}: QAIZ セクター ${i.sector} と産業グループ ${i.industry} (GICS ${g.gicsSector}) が食い違う`
    );
  }
});

test("分類: 整合チェックは食い違いを実際に検出する (わざと壊した銘柄)", () => {
  // 銀行セクターに半導体の産業グループを付けたら落ちなければならない
  const broken: Instrument = {
    symbol: "BROKEN", name: "x", nameJa: "x", region: "US", sector: "banks",
    role: "constituent", assetClass: "equity", currency: "USD", industry: "semis",
  };
  assert.notEqual(INDUSTRY_GROUPS[broken.industry!].gicsSector, expectedGicsSector(broken.sector));
});

test("分類: 産業グループは GICS の 25 グループで、コードが一意", () => {
  const codes = Object.values(INDUSTRY_GROUPS).map((g) => g.code);
  assert.equal(codes.length, 25);
  assert.equal(new Set(codes).size, 25);
  for (const [id, g] of Object.entries(INDUSTRY_GROUPS)) {
    assert.ok(g.code.startsWith(g.gicsSector), `${id}: コード ${g.code} が GICS ${g.gicsSector} 配下でない`);
  }
});

test("分類: 1 つのセルにセクター代表 (sector-proxy) は高々 1 本", () => {
  for (const c of sectorCells()) {
    const proxies = c.members.filter((m) => m.role === "sector-proxy");
    assert.ok(proxies.length <= 1, `${c.region}/${c.sector} に代表が ${proxies.map((p) => p.symbol)}`);
  }
});

test("分類: 全セクター ID がメタ定義を持つ", () => {
  for (const i of UNIVERSE) assert.ok(SECTOR_META[i.sector], `${i.symbol}: ${i.sector}`);
});

/* ------------------------------------------------------------------ */
/* シンボルの書式と通貨                                                */
/* ------------------------------------------------------------------ */

/** Yahoo の取引所サフィックス → 取引通貨 */
const SUFFIX_CURRENCY: Record<string, string> = {
  T: "JPY", L: "GBP", DE: "EUR", PA: "EUR", AS: "EUR", MI: "EUR", MC: "EUR", HE: "EUR",
  BR: "EUR", SW: "CHF", CO: "DKK", ST: "SEK", OL: "NOK", HK: "HKD", SS: "CNY", SZ: "CNY",
  NS: "INR", KS: "KRW", TW: "TWD", AX: "AUD", TO: "CAD", SA: "BRL",
};

/** サフィックスの規則に合わないことを **実測で確かめた** 銘柄だけを書く (推測で足さない) */
const CURRENCY_EXCEPTIONS: Record<string, string> = {
  "CPG.L": "USD", // ロンドン上場・米ドル建て (2026-11-13 実測)
};

function expectedCurrency(i: Instrument): string | null {
  if (i.assetClass !== "equity" && i.assetClass !== "etf") return null;
  if (CURRENCY_EXCEPTIONS[i.symbol]) return CURRENCY_EXCEPTIONS[i.symbol];
  const m = /\.([A-Z]{1,2})$/.exec(i.symbol);
  if (!m) return "USD"; // サフィックス無しは米国上場
  return SUFFIX_CURRENCY[m[1]] ?? "UNKNOWN-SUFFIX";
}

test("シンボル: 取引所サフィックスと通貨が整合する (書き間違いの検出)", () => {
  for (const i of UNIVERSE) {
    const want = expectedCurrency(i);
    if (want === null) continue;
    assert.equal(i.currency, want, `${i.symbol} の通貨 ${i.currency} がサフィックスと合わない`);
  }
});

test("シンボル: サフィックス検査は食い違いを実際に検出する", () => {
  const wrong: Instrument = {
    symbol: "7203.T", name: "x", nameJa: "x", region: "JP", sector: "discretionary",
    role: "constituent", assetClass: "equity", currency: "USD",
  };
  assert.notEqual(wrong.currency, expectedCurrency(wrong));
});

test("通貨照合: 一致・大文字小文字違い (GBp)・欠損は通し、別通貨は落とす", () => {
  assert.equal(currencyMatches("USD", "USD"), true);
  assert.equal(currencyMatches("GBP", "GBp"), true);
  assert.equal(currencyMatches("JPY", ""), true);
  assert.equal(currencyMatches("JPY", null), true);
  assert.equal(currencyMatches("JPY", "USD"), false);
  assert.equal(currencyMatches("EUR", "CHF"), false);
});

/* ------------------------------------------------------------------ */
/* シャードと無料枠の予算                                              */
/* ------------------------------------------------------------------ */

test("シャード: 全銘柄が 24 時間以内に一巡する (無料枠で持てるユニバースの上限)", () => {
  // cron は 15 分ごと = 1 日 96 実行。シャード数が 96 以上になると一巡が 1 日を超え、
  // 日次の横断比較に 2 日前の価格が混ざる。ちょうど 96 だと各シャードが毎日同じ時刻に
  // 当たり、特定の市場だけ常に場中の価格を拾うので、95 以下に抑える。
  assert.ok(
    DEFAULT_SHARDS <= 95,
    `シャード数 ${DEFAULT_SHARDS} — ユニバースが無料枠の 1 日一巡の上限を超えている。銘柄を減らすこと`
  );
});

test("拡張ユニバース: 中核より後に取りに行く (priority 6) / 個別株だけ", () => {
  const ext = UNIVERSE.filter((i) => i.priority === 6);
  assert.ok(ext.length > 400, `拡張ユニバースが ${ext.length} 銘柄しか無い`);
  for (const i of ext) {
    assert.equal(i.role, "constituent", i.symbol);
    assert.equal(i.assetClass, "equity", i.symbol);
    assert.ok(i.industry, `${i.symbol} に産業グループが無い`);
  }
  const core = UNIVERSE.filter((i) => (i.priority ?? 5) < 6);
  assert.ok(Math.max(...core.map((i) => i.priority ?? 5)) < 6);
});

test("シャード: 既定の分割数なら、どのシャードも 1 実行の予算に収まる", () => {
  const per = priceBudgetPerRun();
  assert.ok(per > 0);
  assert.ok(maxShardCost(DEFAULT_SHARDS) <= per, `最大 ${maxShardCost(DEFAULT_SHARDS)} > 予算 ${per}`);
});

test("シャード: 自動分割数は予算に収まる最小の数", () => {
  const per = priceBudgetPerRun();
  const n = autoShardCount(per);
  assert.ok(maxShardCost(n) <= per);
  if (n > 1) assert.ok(maxShardCost(n - 1) > per, "1 つ少なくても収まるなら最小ではない");
});

test("シャード: 予算を絞ると分割数が増える (自動追随)", () => {
  assert.ok(autoShardCount(10) > autoShardCount(priceBudgetPerRun()));
});

test("シャード: 既定の分割数で全銘柄がちょうど 1 回ずつ現れる", () => {
  const seen: string[] = [];
  for (let s = 0; s < DEFAULT_SHARDS; s++) seen.push(...shardUniverse(s, DEFAULT_SHARDS).map((i) => i.symbol));
  assert.equal(seen.length, UNIVERSE.length);
  assert.equal(new Set(seen).size, UNIVERSE.length);
});

test("シャード: コストの偏りは 1 銘柄分 (最大 2 本) 以内", () => {
  const costs = Array.from({ length: DEFAULT_SHARDS }, (_, s) =>
    shardUniverse(s, DEFAULT_SHARDS).reduce((a, i) => a + fetchCost(i), 0)
  );
  assert.ok(Math.max(...costs) - Math.min(...costs) <= 2, `偏り ${Math.min(...costs)}..${Math.max(...costs)}`);
});

/* ------------------------------------------------------------------ */
/* セル集計: テーマ ETF がセクターの読みを歪めない                      */
/* ------------------------------------------------------------------ */

function rec(symbol: string, role: Instrument["role"], closes: number[]): InstrumentRecord {
  const inst: Instrument = {
    symbol, name: symbol, nameJa: symbol, region: "US", sector: "energy",
    role, assetClass: role === "constituent" ? "equity" : "etf", currency: "USD",
  };
  const s: Series = { symbol, name: symbol, currency: "USD", bars: bars(closes), source: "yahoo", fetchedAt: "x" };
  return analyzeInstrument(inst, s, null);
}

test("セル集計: 代表 ETF/構成銘柄があるセルでは role=etf を技術指標の集計に混ぜない", () => {
  const records: Record<string, InstrumentRecord> = {
    XLE: rec("XLE", "sector-proxy", trending(300, 100, 0.002)),
    XOM: rec("XOM", "constituent", trending(300, 100, 0.002)),
    // 下落基調のテーマ ETF。混ざれば 200日線超え比率が 100% から落ちる
    TAN: rec("TAN", "etf", trending(300, 100, -0.003)),
    ICLN: rec("ICLN", "etf", trending(300, 100, -0.003)),
  };
  const row = buildSectorAggregates(records).find((r) => r.region === "US" && r.sector === "energy");
  assert.ok(row);
  assert.equal(row!.pctAbove200dma, 100, "テーマ ETF が 200日線超え比率に混ざっている");
  assert.equal(row!.proxySymbol, "XLE");
  assert.ok(row!.memberCount >= 4, "件数には ETF も含めて開示する");
});

test("セル集計: ETF しか無いセル (債券など) は ETF で代用して値を出す", () => {
  const mk = (symbol: string, closes: number[]) => {
    const inst: Instrument = {
      symbol, name: symbol, nameJa: symbol, region: "EM", sector: "bonds",
      role: "etf", assetClass: "etf", currency: "USD",
    };
    const s: Series = { symbol, name: symbol, currency: "USD", bars: bars(closes), source: "yahoo", fetchedAt: "x" };
    return analyzeInstrument(inst, s, null);
  };
  const records = { EMB: mk("EMB", walk(300, 3)) };
  const row = buildSectorAggregates(records).find((r) => r.region === "EM" && r.sector === "bonds");
  assert.ok(row, "ETF だけのセルが消えている");
  assert.ok(row!.r1m !== null);
});

test("市場の幅: 個別株だけを数える (ETF・セクター代表は母数に入れない)", async () => {
  const { computeBreadth } = await import("../src/analytics/breadth.ts");
  const up = (s: string, role: Instrument["role"]) => rec(s, role, trending(300, 100, 0.002));
  const down = (s: string) => rec(s, "etf", trending(300, 100, -0.003));
  const b = computeBreadth("t", [up("A", "constituent"), up("B", "constituent"), up("G", "constituent"), up("C", "sector-proxy"), down("D"), down("E"), down("F")]);
  assert.ok(b);
  assert.equal(b!.count, 3, "セクター代表 ETF が株の幅の母数に入っている");
  assert.equal(b!.evaluated200, 3);
  assert.equal(b!.pctAbove200dma, 100);
});
