import test from "node:test";
import assert from "node:assert/strict";

import {
  emptyScorecard,
  scoreEntry,
  summarizeScorecard,
  updateLedgers,
} from "../src/forecast.ts";
import type { ForecastLedger } from "../src/forecast.ts";
import type { Bar, OutlookBoard, SectorOutlookRow, Series } from "../src/types.ts";

/*
 * 予測履歴は「後から書き換えられない」ことだけが価値。
 * 正常に記録できることより、**書き換わらないこと・先読みしないこと** を検査する。
 */

const DAY = 86400;
const T0 = Date.UTC(2026, 0, 5) / 1000; // 月曜

/** 平日だけのバー列 */
function mkBars(closes: number[]): Bar[] {
  const out: Bar[] = [];
  let t = T0;
  for (const c of closes) {
    while ([0, 6].includes(new Date(t * 1000).getUTCDay())) t += DAY;
    out.push({ t, o: c, h: c, l: c, c, v: 1 });
    t += DAY;
  }
  return out;
}

const series = (symbol: string, closes: number[]): Series => ({
  symbol, name: symbol, currency: "USD", bars: mkBars(closes), source: "yahoo", fetchedAt: "x",
});

const dayOf = (b: Bar) => new Date(b.t * 1000).toISOString().slice(0, 10);

function row(over: Partial<SectorOutlookRow> = {}): SectorOutlookRow {
  return {
    region: "US", sector: "tech", nameJa: "米国 情報技術", proxySymbol: "XLK", memberCount: 10,
    z: 0.8, score: 82, direction: "up", conviction: 60, coverage: 0.9, agreement: 0.8,
    rank: 1, topDriver: null, topRisk: null, invalidated: false, ...over,
  };
}

const board = (rows: SectorOutlookRow[]): OutlookBoard => ({
  asOf: "x", horizon: "1ヶ月", bullish: [], bearish: [], all: rows, method: "", weights: [],
});

const benchmarkOf = () => "^GSPC";

test("採点: 起点は見えていた終値の次のバー (見た終値では建てない)", () => {
  // bar=3 本目 (100)。翌日 110 に跳ね、その 5 本後が 121。
  const closes = [100, 100, 100, 110, 110, 110, 110, 110, 121, 121];
  const bars = mkBars(closes);
  const o = scoreEntry({ bar: dayOf(bars[2]) }, bars, null, 5)!;
  // 起点 110 → 121 = +10%。見えていた終値 100 を起点にすると +21% になり、
  // 予測を出した後には取れない 1 日分の値動きを成績に入れてしまう。
  assert.ok(Math.abs(o.r - 0.1) < 1e-9, `r=${o.r}`);
  assert.equal(o.x, null, "ベンチマークが無いのに超過リターンが入っている");
});

test("採点: 満期が来ていなければ採点しない。barDate が系列に無ければ採点しない", () => {
  const bars = mkBars([100, 101, 102, 103, 104]);
  assert.equal(scoreEntry({ bar: dayOf(bars[2]) }, bars, null, 5), null);
  assert.equal(scoreEntry({ bar: "1999-01-01" }, bars, null, 1), null);
});

test("採点: 超過リターンは同じ暦日区間のベンチマークを引く。日付が揃わなければ null", () => {
  const bars = mkBars([100, 100, 110, 121]);
  const bench = mkBars([50, 50, 50, 55]);
  const o = scoreEntry({ bar: dayOf(bars[1]) }, bars, bench, 1)!;
  assert.ok(Math.abs(o.r - 0.1) < 1e-9);
  assert.ok(Math.abs(o.x! - 0.0) < 1e-9, `x=${o.x}`);
  // ベンチマークに起点の日が無い
  const o2 = scoreEntry({ bar: dayOf(bars[1]) }, bars, bench.slice(0, 2), 1)!;
  assert.equal(o2.x, null, "ベンチマーク欠損を 0 で埋めている");
});

test("台帳: 価格を取り直した proxy だけ記録する。1 日 1 件・先勝ち", () => {
  const now = Date.UTC(2026, 1, 2, 3) ;
  const xlk = series("XLK", [100, 101, 102]);
  const input = {
    outlook: board([row(), row({ proxySymbol: "XLF", sector: "financials", rank: 2 })]),
    fetched: new Map([["XLK", xlk]]),
    benchSeries: {},
    benchmarkOf,
    now,
  };
  const r1 = updateLedgers(input, {}, emptyScorecard());
  assert.deepEqual(Object.keys(r1.ledgers), ["XLK"], "取り直していない proxy まで記録している");
  assert.equal(r1.recorded, 1);
  const e = r1.ledgers.XLK.entries[0];
  assert.equal(e.px, 102);
  assert.equal(e.bar, dayOf(xlk.bars[2]));
  assert.equal(r1.scorecard.since, e.d);

  // 同じ日にもう一度。順位が変わっていても上書きしない
  const again = updateLedgers(
    { ...input, outlook: board([row({ z: -2, score: 5, direction: "down", rank: 9 })]), now: now + 3600_000 },
    { XLK: r1.ledgers.XLK },
    r1.scorecard
  );
  assert.equal(again.recorded, 0);
  assert.equal(Object.keys(again.ledgers).length, 0, "変更が無いのに書き込もうとしている");
});

test("台帳: 材料が揃っていないセルは記録しない", () => {
  const r = updateLedgers(
    {
      outlook: board([row({ coverage: 0.3 })]),
      fetched: new Map([["XLK", series("XLK", [100, 101])]]),
      benchSeries: {}, benchmarkOf, now: Date.UTC(2026, 1, 2),
    },
    {},
    emptyScorecard()
  );
  assert.equal(r.recorded, 0);
});

test("台帳: 満期が来たら 1 度だけ採点し、以後は書き換えない", () => {
  const closes = [100, 100, 100, 100, 100, 100, 100, 100, 100, 100];
  const first = series("XLK", closes.slice(0, 3));
  const day1 = Date.UTC(2026, 1, 2);
  const r1 = updateLedgers(
    { outlook: board([row()]), fetched: new Map([["XLK", first]]), benchSeries: {}, benchmarkOf, now: day1 },
    {},
    emptyScorecard()
  );

  // 7 本後: 起点 (4 本目) = 100、5 本後 (9 本目) = 120
  const later = series("XLK", [...closes.slice(0, 8), 120, 120]);
  const bench = series("^GSPC", [...closes.slice(0, 8), 110, 110]);
  const day2 = day1 + 14 * DAY * 1000;
  const r2 = updateLedgers(
    { outlook: board([row()]), fetched: new Map([["XLK", later]]), benchSeries: { "^GSPC": bench }, benchmarkOf, now: day2 },
    { XLK: r1.ledgers.XLK },
    r1.scorecard
  );
  const scoredEntry = r2.ledgers.XLK.entries[0];
  assert.ok(Math.abs(scoredEntry.o!.h5!.r - 0.2) < 1e-6);
  assert.ok(Math.abs(scoredEntry.o!.h5!.x! - (0.2 - 0.1)) < 1e-6);
  assert.equal(scoredEntry.o!.h21, undefined, "満期前の地平が採点されている");
  assert.equal(r2.scorecard.horizons.h5.n, 1);
  assert.equal(r2.scorecard.horizons.h5.up.hits, 1);
  // 予測そのものは記録時のまま
  assert.equal(scoredEntry.z, 0.8);
  assert.equal(scoredEntry.px, 100);

  // 価格が後から訂正されても、入った採点は書き換えない
  const revised = series("XLK", [...closes.slice(0, 8), 50, 50, 50]);
  const r3 = updateLedgers(
    { outlook: board([row()]), fetched: new Map([["XLK", revised]]), benchSeries: { "^GSPC": bench }, benchmarkOf, now: day2 + 3600_000 },
    { XLK: r2.ledgers.XLK },
    r2.scorecard
  );
  const kept = (r3.ledgers.XLK ?? r2.ledgers.XLK).entries[0];
  assert.ok(Math.abs(kept.o!.h5!.r - 0.2) < 1e-6, "過去の採点が書き換わった");
  assert.equal(r3.scorecard.horizons.h5.n, 1, "同じ予測を二重に集計している");
});

test("集計: 件数が足りなければ相関は null。注意書きが必ず付く", () => {
  const s = summarizeScorecard(emptyScorecard());
  assert.equal(s.horizons.length, 3);
  assert.equal(s.horizons[0].zExcessCorrelation, null);
  assert.equal(s.horizons[0].up.hitRate, null, "0 件なのに的中率 0% と表示される");
  assert.ok(s.caveats.some((c) => c.includes("独立な標本数ではなく")));
});

test("台帳: 入力を破壊しない (渡した台帳がそのまま残る)", () => {
  const led: ForecastLedger = {
    schema: "qaiz.forecast/1", symbol: "XLK", region: "US", sector: "tech", benchmark: "^GSPC", entries: [],
  };
  const frozen = JSON.stringify(led);
  updateLedgers(
    { outlook: board([row()]), fetched: new Map([["XLK", series("XLK", [1, 2, 3])]]), benchSeries: {}, benchmarkOf, now: Date.UTC(2026, 1, 2) },
    { XLK: led },
    emptyScorecard()
  );
  assert.equal(JSON.stringify(led), frozen);
});
