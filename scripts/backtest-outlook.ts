/**
 * セクター見通しを、過去の各時点で **本番と同じコード** で作り直す。
 *
 *   node scripts/backtest-outlook.ts [--step 5] [--out data/raw/outlook_history.ndjson]
 *
 * 入力は data/raw/yahoo/<symbol>.json (Yahoo chart API の応答を保存したもの)。
 * 各判断日 D について、D までのバーだけを各銘柄に渡し、analyzeInstrument →
 * applyCrossSection → buildSectorAggregates → computeRegime → buildOutlook を通す。
 * 画面に出ている順位と、検証する順位が同じ計算から出ることを保証するための作り。
 *
 * ## 再現できるもの・できないもの
 *
 * 価格だけで決まる柱 (トレンド・相対力・加速・短期リバーサル・リスク・レジーム整合・
 * 平均回帰・市場の地合い) は再現できる。次の柱は **再現しない**:
 *   - 業績改定 / バリュエーション / 質・成長 … 過去時点の予想・財務が無料では手に入らない。
 *     今の値を過去に当てはめると先読みになる
 *   - ニュース … 過去の見出しを持っていない
 *   - 参加の幅 … 構成銘柄 (今の大型株) を過去に当てはめると生存者バイアスになる。
 *     代表 ETF 1 本だけの「幅」はトレンドの写しなので、検証側で除外する
 * したがって、ここで検証できるのは 13 本のうち 8 本。残りは「未検証」のまま。
 *
 * ## 先読みを入れないために
 *
 *   - 判断日 D の特徴量は、UTC 暦日が D 以前のバーだけから作る (米国の引け後に判断する想定)
 *   - その時点で 10 日以上バーが無い銘柄は、当時「止まっていた」ものとして外す
 *   - 結果の採点 (その後のリターン) はこのスクリプトではやらない。lab 側が、
 *     D の次のバーを起点に計算する
 *
 * 価格は配当・分割調整後。調整は後から遡って掛かるが、リターンの比には影響しない。
 * 対象の ETF・指数は「今ある」ものなので、途中で廃止された ETF は入っていない (生存者バイアス。
 * セクター代表 ETF では小さいが、ゼロではない)。
 */
import fs from "node:fs";
import path from "node:path";

import { buildSectorAggregates } from "../src/analytics/aggregate.ts";
import { buildOutlook } from "../src/analytics/outlook.ts";
import { computeRegime } from "../src/analytics/regime.ts";
import { rotationPoint } from "../src/analytics/rotation.ts";
import { REGION_META } from "../src/config/sectors.ts";
import { parseYahooChart } from "../src/datasources/yahoo.ts";
import { analyzeInstrument, applyCrossSection, hotList } from "../src/pipeline.ts";
import type { Bar, InstrumentRecord, RotationPoint, Series } from "../src/types.ts";

const arg = (name: string, fallback: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
};
const ROOT = path.join(import.meta.dirname, "..");
const RAW = path.join(ROOT, "data", "raw", "yahoo");
const OUT = path.resolve(ROOT, arg("out", "data/raw/outlook_history.ndjson"));
const STEP = Number(arg("step", "5"));
const WARMUP = 300; // 200 日線・12-1 モメンタムが出そろうまで
const KEEP = 520; // 本番が Yahoo から取る 2 年ぶんと同じ長さ
const STALE_DAYS = 10;

const dayOf = (t: number) => Math.floor(t / 86400);
const iso = (day: number) => new Date(day * 86400_000).toISOString().slice(0, 10);

const instruments = hotList();
const all = new Map<string, Series>();
for (const inst of instruments) {
  const f = path.join(RAW, `${encodeURIComponent(inst.symbol)}.json`);
  if (!fs.existsSync(f)) continue;
  const s = parseYahooChart(JSON.parse(fs.readFileSync(f, "utf8")), inst.symbol, null);
  if (s) all.set(inst.symbol, s);
}
const spx = all.get("^GSPC");
if (!spx) throw new Error("^GSPC の価格が無い。先に data/raw/yahoo を用意すること");

/** D 以前の最後のバーの位置 (無ければ -1) */
function lastIndexOnOrBefore(bars: Bar[], day: number): number {
  let lo = 0;
  let hi = bars.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (dayOf(bars[mid].t) <= day) {
      ans = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return ans;
}

const out = fs.createWriteStream(OUT);
let dates = 0;
let rows = 0;
let weights: Record<string, number> = {};
for (let k = WARMUP; k < spx.bars.length; k += STEP) {
  const day = dayOf(spx.bars[k].t);
  const sliced = new Map<string, Series>();
  for (const [sym, s] of all) {
    const i = lastIndexOnOrBefore(s.bars, day);
    if (i < 60) continue;
    if (day - dayOf(s.bars[i].t) > STALE_DAYS) continue;
    sliced.set(sym, { ...s, bars: s.bars.slice(Math.max(0, i + 1 - KEEP), i + 1), fetchedAt: `${iso(day)}T22:00:00.000Z` });
  }

  const records: Record<string, InstrumentRecord> = {};
  const rotation: RotationPoint[] = [];
  for (const inst of instruments) {
    const s = sliced.get(inst.symbol);
    if (!s) continue;
    const bench = sliced.get(REGION_META[inst.region]?.benchmark ?? "^GSPC") ?? sliced.get("^GSPC") ?? null;
    records[inst.symbol] = analyzeInstrument(inst, s, bench);
    if (inst.role === "sector-proxy" && bench && bench.symbol !== inst.symbol) {
      const p = rotationPoint(inst, s.bars, bench.bars);
      if (p) rotation.push(p);
    }
  }
  applyCrossSection(records, undefined);
  const regime = computeRegime(records, null, []);
  const board = buildOutlook({
    sectors: buildSectorAggregates(records),
    records,
    rotation,
    regime,
    news: [],
    topN: 9999,
  });
  if (!board) continue;

  dates++;
  weights = Object.fromEntries(board.weights.map((w) => [w.key, w.weight]));
  for (const r of [...board.bullish, ...board.bearish]) {
    if (!r.proxySymbol) continue;
    const pillars: Record<string, number | null> = {};
    for (const p of r.pillars) pillars[p.key] = p.z;
    out.write(
      JSON.stringify({
        d: iso(day),
        region: r.region,
        sector: r.sector,
        sym: r.proxySymbol,
        bench: REGION_META[r.region].benchmark,
        z: r.z,
        score: r.score,
        dir: r.direction,
        cov: r.coverage,
        conv: r.conviction,
        trend: regime?.trend ?? null,
        vol: regime?.volatility ?? null,
        risk: regime?.riskAppetite ?? null,
        p: pillars,
      }) + "\n"
    );
    rows++;
  }
}
out.end();

// 採点用の終値 (判断には使わない。lab が「D の次のバー」からのリターンを作る)
const prices: Record<string, [string, number][]> = {};
for (const [sym, s] of all) prices[sym] = s.bars.map((b) => [iso(dayOf(b.t)), Math.round(b.c * 1e6) / 1e6]);
fs.writeFileSync(path.join(path.dirname(OUT), "outlook_prices.json"), JSON.stringify(prices));

fs.writeFileSync(
  path.join(path.dirname(OUT), "outlook_meta.json"),
  JSON.stringify({ step: STEP, dates, rows, symbols: all.size, first: iso(dayOf(spx.bars[WARMUP].t)), last: iso(dayOf(spx.bars[spx.bars.length - 1].t)), weights })
);
console.log(`判断日 ${dates} / 行 ${rows} / 銘柄 ${all.size} → ${OUT}`);
