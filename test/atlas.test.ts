import test from "node:test";
import assert from "node:assert/strict";

import { ATLAS_COLS, atlasRow, buildAtlas } from "../src/atlas.ts";
import { STALE_AFTER_DAYS, analyzeInstrument, applyCrossSection, isStale } from "../src/pipeline.ts";
import { UNIVERSE } from "../src/config/universe.ts";
import type { Instrument, InstrumentRecord, Series, Snapshot } from "../src/types.ts";
import { bars, walk } from "./helpers.ts";

const eq = (symbol: string): Instrument => ({
  symbol, name: symbol, nameJa: symbol, region: "US", sector: "tech",
  role: "constituent", assetClass: "equity", currency: "USD", industry: "tech-hardware",
});
const fund = (symbol: string): Instrument => ({
  symbol, name: symbol, nameJa: symbol, region: "US", sector: "tech",
  role: "sector-proxy", assetClass: "etf", currency: "USD",
});
const rec = (inst: Instrument, closes: number[]): InstrumentRecord => {
  const s: Series = { symbol: inst.symbol, name: inst.symbol, currency: "USD", bars: bars(closes), source: "yahoo", fetchedAt: "x" };
  return analyzeInstrument(inst, s, null);
};
const lastBarMs = (r: InstrumentRecord) => Date.parse(`${r.dataQuality.lastBarDate}T00:00:00Z`);

test("順位: 個別株とファンドは別の土俵で順位を付ける", () => {
  const records: Record<string, InstrumentRecord> = {};
  for (let i = 0; i < 8; i++) records[`F${i}`] = rec(fund(`F${i}`), walk(300, i + 1));
  for (let i = 0; i < 8; i++) records[`E${i}`] = rec(eq(`E${i}`), walk(300, i + 50));
  applyCrossSection(records, undefined);

  const funds = Object.values(records).filter((r) => r.instrument.role === "sector-proxy");
  assert.ok(funds.every((r) => r.factors?.rankGroup === "fund"));
  assert.equal(funds[0].factors!.peerCount, 8, "ファンドの順位表に個別株が混ざっている");
  assert.deepEqual(
    funds.map((r) => r.factors!.rank).sort((a, b) => a! - b!),
    [1, 2, 3, 4, 5, 6, 7, 8]
  );
  // ファンダメンタルズが 1 つも無い個別株 (被覆 0.35) は、個別株の順位に入れない
  const equities = Object.values(records).filter((r) => r.instrument.role === "constituent");
  for (const r of equities) {
    assert.equal(r.factors!.rankGroup, "equity");
    assert.equal(r.factors!.composite, null, "材料が 2 因子しか無い株に総合点が付いている");
    assert.equal(r.factors!.rank, null);
  }
});

test("鮮度: 古い銘柄は順位から外し、理由を警告に残す", () => {
  const records: Record<string, InstrumentRecord> = {};
  for (let i = 0; i < 6; i++) records[`F${i}`] = rec(fund(`F${i}`), walk(300, i + 1));
  const now = lastBarMs(records.F0) + 86_400_000;
  // F5 だけ価格が止まっている
  records.F5.dataQuality.lastBarDate = new Date(now - (STALE_AFTER_DAYS + 5) * 86_400_000).toISOString().slice(0, 10);

  applyCrossSection(records, undefined, { now });
  assert.equal(isStale(records.F5, now), true);
  assert.equal(records.F5.factors, null, "止まった銘柄が順位表に残っている");
  assert.ok(records.F5.dataQuality.warnings.some((w) => w.includes("順位から除外")));
  assert.equal(records.F0.factors!.peerCount, 5);

  // 価格が戻れば警告も消える (警告が積み上がらない)
  records.F5.dataQuality.lastBarDate = records.F0.dataQuality.lastBarDate;
  applyCrossSection(records, undefined, { now });
  assert.ok(records.F5.factors);
  assert.ok(!records.F5.dataQuality.warnings.some((w) => w.includes("順位から除外")));
  applyCrossSection(records, undefined, { now });
  assert.equal(records.F5.dataQuality.warnings.filter((w) => w.includes("順位から除外")).length, 0);
});

test("アトラス: 列と行の長さが一致し、欠損は null のまま出る", () => {
  const r = rec(eq("AAPL"), walk(300, 3));
  const row = atlasRow(r, lastBarMs(r));
  assert.equal(row.length, ATLAS_COLS.length);
  const get = (c: (typeof ATLAS_COLS)[number]) => row[ATLAS_COLS.indexOf(c)];
  assert.equal(get("symbol"), "AAPL");
  assert.equal(get("stale"), 0);
  assert.equal(get("composite"), null, "計算していないスコアが 0 で埋まっている");
  assert.equal(get("beta"), null, "ベンチマーク無しの β が 0 で埋まっている");
  assert.equal(typeof get("last"), "number");
});

test("アトラス: 保有に依らず全銘柄を同じ形で返す (問い合わせの中身を受け取らない)", () => {
  assert.equal(buildAtlas.length <= 5, true);
  const some = UNIVERSE.slice(0, 40);
  const records: Record<string, InstrumentRecord> = {};
  some.forEach((inst, i) => {
    records[inst.symbol] = rec(inst, walk(300, i + 1));
  });
  const meta = {
    generatedAt: "2026-11-13T00:00:00.000Z", version: "t", sectors: [], rotation: [], breadth: [],
    regime: null, correlation: null, news: [], newsBrief: null,
    meta: { universeSize: UNIVERSE.length, covered: 40, shard: 0, shards: 1, fetches: 0, aiModel: "", dataSources: [], elapsedMs: 0, errors: [] },
  } as unknown as Omit<Snapshot, "records" | "outlook">;
  const atlas = buildAtlas(meta, records, null, null, lastBarMs(records[some[0].symbol]));
  assert.equal(atlas.schema, "qaiz.atlas/1");
  assert.equal(atlas.rows.length, 40);
  assert.equal(atlas.covered, 40);
  assert.ok(atlas.rows.every((r) => r.length === atlas.cols.length));
  assert.ok(atlas.note.includes("予測でも売買の推奨でもない"));
  // 1,400 銘柄でも 1 往復で配れる大きさ (1 行 ~250 バイトを上限の目安にする)
  const bytesPerRow = JSON.stringify(atlas.rows).length / atlas.rows.length;
  assert.ok(bytesPerRow < 320, `1 行 ${bytesPerRow.toFixed(0)} バイト`);
});
