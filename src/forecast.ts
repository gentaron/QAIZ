import { VERSION } from "./config/index.ts";
import { jstDate } from "./pit.ts";
import { kvGet, kvMget, kvMput } from "./storage.ts";
import type { Bar, Env, OutlookBoard, Series } from "./types.ts";

/**
 * 予測履歴 (フォーキャスト台帳) と、その採点。
 *
 * ## なぜ必要か
 *
 * セクター見通しは毎回上書きされる。上書きされる順位は、後から「当たっていたか」を
 * 確かめられない。過去の順位をあとで再計算しても、データの訂正やコードの変更で
 * 結果が変わるので、それは当時の予測ではない。
 *
 * ここでは **公開した時点の値をそのまま残し、二度と書き換えない**。
 * 採点 (その後の実現リターン) だけを、満期が来たときに 1 度だけ書き足す。
 *
 * ## 記録の単位
 *
 * セクター代表 ETF (proxy) ごとに 1 本の台帳 `fcs:<symbol>` を持つ。
 * 追記するのは **その proxy の価格を今回実際に取り直した実行だけ**。価格が古いまま
 * 「今日の予測」を名乗らないため (シャード巡回なので、銘柄ごとに鮮度が違う)。
 * 1 日 1 件・先勝ち (PIT ジャーナルと同じ規律)。
 *
 * ## 採点の時間軸 — 見た終値では建てられない
 *
 *     barDate D     … 予測を作ったときに見えていた最後の終値の日
 *     起点          … D の **次の** バーの終値 (D の終値を見てから D の終値では買えない)
 *     h 営業日後    … 起点から h 本あとの終値
 *     実現リターン  … C[起点+h] / C[起点] − 1
 *     超過リターン  … 同じ暦日区間の地域ベンチマークのリターンを引いたもの
 *
 * ベンチマークの同じ日付が揃わなければ超過リターンは null (0 で埋めない)。
 *
 * ## 読み方の限界
 *
 * - 予測は毎日出るので、21 営業日の実現リターンは隣どうしで大きく重なる。
 *   件数 n は独立な標本数ではない。有意性の判定には使えない。
 * - 蓄積を始めた日より前の成績は存在しない。作り直すこともしない。
 * - これは記述であって、将来の成績を約束するものではない。
 */

export const FORECAST_SCHEMA = "qaiz.forecast/1";
export const FORECAST_HORIZONS = [5, 21, 63] as const;
export type Horizon = (typeof FORECAST_HORIZONS)[number];

/** 1 proxy あたりに残す件数。400 件 × ~170 B ≒ 68 KB で DO の 1 値上限 (128 KiB) に収まる */
export const FORECAST_MAX_ENTRIES = 400;

const LEDGER_PREFIX = "fcs:";
const SCORECARD_KEY = "fc:scorecard:v1";

export interface ForecastOutcome {
  /** 実現リターン */
  r: number;
  /** 地域ベンチマーク対比の超過リターン (ベンチマークの日付が揃わなければ null) */
  x: number | null;
  /** 採点した時刻 */
  at: string;
}

export interface ForecastEntry {
  /** 記録日 (JST)。1 日 1 件のキー */
  d: string;
  /** 記録した時刻 (実際の観測時刻。後から変えない) */
  at: string;
  /** 予測を作ったときに見えていた最後の終値の日 */
  bar: string;
  /** その終値 */
  px: number;
  /** 合成 Z */
  z: number;
  /** 0-100 の相対スコア */
  score: number;
  dir: "up" | "down" | "neutral";
  /** 全セル中の順位 / 全セル数 */
  rank: number;
  of: number;
  /** 材料一致度 [0,100] (確率ではない) と材料の充足率 [0,1] */
  conv: number;
  cov: number;
  /** この予測を作ったコードの版 */
  model: string;
  /** 採点。満期が来た地平だけ入る。一度入ったら書き換えない */
  o?: Partial<Record<`h${Horizon}`, ForecastOutcome>>;
}

export interface ForecastLedger {
  schema: typeof FORECAST_SCHEMA;
  symbol: string;
  region: string;
  sector: string;
  benchmark: string;
  entries: ForecastEntry[];
}

/** 地平ごとの累積集計。満期が来た採点を 1 度ずつ足し込む */
export interface HorizonStats {
  /** 採点済みの件数 (重なりがあるので独立な標本数ではない) */
  n: number;
  /** 超過リターンが取れた件数 */
  nExcess: number;
  up: { n: number; hits: number; sumExcess: number };
  down: { n: number; hits: number; sumExcess: number };
  neutral: { n: number; sumExcess: number };
  /** z と超過リターンのプール相関を出すための積和 */
  sz: number;
  sx: number;
  szz: number;
  sxx: number;
  szx: number;
}

export interface Scorecard {
  schema: typeof FORECAST_SCHEMA;
  /** 記録を始めた日 (これより前の成績は存在しない) */
  since: string | null;
  updatedAt: string | null;
  /** これまでに記録した予測の件数 */
  recorded: number;
  horizons: Record<`h${Horizon}`, HorizonStats>;
}

function emptyStats(): HorizonStats {
  return {
    n: 0,
    nExcess: 0,
    up: { n: 0, hits: 0, sumExcess: 0 },
    down: { n: 0, hits: 0, sumExcess: 0 },
    neutral: { n: 0, sumExcess: 0 },
    sz: 0, sx: 0, szz: 0, sxx: 0, szx: 0,
  };
}

export function emptyScorecard(): Scorecard {
  return {
    schema: FORECAST_SCHEMA,
    since: null,
    updatedAt: null,
    recorded: 0,
    horizons: { h5: emptyStats(), h21: emptyStats(), h63: emptyStats() },
  };
}

const dayOf = (t: number) => new Date(t * 1000).toISOString().slice(0, 10);

/**
 * 1 件の予測を採点する。満期が来ていなければ null。
 *
 * 起点は barDate の次のバー。barDate が系列に無い (系列が作り直された等) 場合は
 * 採点しない — 近い日で代用すると、起点がずれた採点が混ざる。
 */
export function scoreEntry(
  entry: Pick<ForecastEntry, "bar">,
  bars: Bar[],
  benchBars: Bar[] | null,
  horizon: number
): { r: number; x: number | null } | null {
  const i = bars.findIndex((b) => dayOf(b.t) === entry.bar);
  if (i < 0) return null;
  const start = i + 1;
  const end = start + horizon;
  if (end >= bars.length) return null;
  const c0 = bars[start].c;
  const c1 = bars[end].c;
  if (!(c0 > 0) || !(c1 > 0)) return null;
  const r = c1 / c0 - 1;

  let x: number | null = null;
  if (benchBars) {
    const d0 = dayOf(bars[start].t);
    const d1 = dayOf(bars[end].t);
    const b0 = benchBars.find((b) => dayOf(b.t) === d0);
    const b1 = benchBars.find((b) => dayOf(b.t) === d1);
    if (b0 && b1 && b0.c > 0 && b1.c > 0) x = r - (b1.c / b0.c - 1);
  }
  return { r, x };
}

function addToStats(s: HorizonStats, e: ForecastEntry, o: { r: number; x: number | null }): void {
  s.n++;
  if (o.x === null) return;
  s.nExcess++;
  if (e.dir === "up") {
    s.up.n++;
    s.up.sumExcess += o.x;
    if (o.x > 0) s.up.hits++;
  } else if (e.dir === "down") {
    s.down.n++;
    s.down.sumExcess += o.x;
    if (o.x < 0) s.down.hits++;
  } else {
    s.neutral.n++;
    s.neutral.sumExcess += o.x;
  }
  s.sz += e.z;
  s.sx += o.x;
  s.szz += e.z * e.z;
  s.sxx += o.x * o.x;
  s.szx += e.z * o.x;
}

export interface ForecastInput {
  outlook: OutlookBoard | null;
  /** 今回の実行で **実際に取り直した** 価格系列 */
  fetched: Map<string, Series>;
  /** ベンチマークの系列 (シンボル → 系列) */
  benchSeries: Record<string, Series | undefined>;
  /** proxy シンボル → 地域ベンチマークのシンボル */
  benchmarkOf: (region: string) => string;
  now?: number;
}

/**
 * 台帳への追記と採点。純粋な計算部分 (ストレージに触らない)。
 * 返り値の ledgers は変更があったものだけ。
 */
export function updateLedgers(
  input: ForecastInput,
  existing: Record<string, ForecastLedger | undefined>,
  scorecard: Scorecard
): { ledgers: Record<string, ForecastLedger>; scorecard: Scorecard; recorded: number; scored: number } {
  const now = input.now ?? Date.now();
  const today = jstDate(now);
  const at = new Date(now).toISOString();
  const out: Record<string, ForecastLedger> = {};
  const card: Scorecard = JSON.parse(JSON.stringify(scorecard));
  let recorded = 0;
  let scored = 0;
  if (!input.outlook) return { ledgers: out, scorecard: card, recorded, scored };

  const total = input.outlook.all.length;
  for (const row of input.outlook.all) {
    const sym = row.proxySymbol;
    if (!sym) continue;
    const series = input.fetched.get(sym);
    if (!series || series.bars.length === 0) continue;

    const benchmark = input.benchmarkOf(row.region);
    const ledger: ForecastLedger = existing[sym]
      ? { ...existing[sym]!, entries: existing[sym]!.entries.map((e) => ({ ...e, o: e.o ? { ...e.o } : undefined })) }
      : { schema: FORECAST_SCHEMA, symbol: sym, region: row.region, sector: row.sector, benchmark, entries: [] };
    let changed = false;

    /* ---- 採点: 満期が来た地平だけ、まだ入っていなければ入れる ---- */
    const bench = input.benchSeries[ledger.benchmark]?.bars ?? null;
    for (const e of ledger.entries) {
      for (const h of FORECAST_HORIZONS) {
        const key = `h${h}` as const;
        if (e.o?.[key]) continue;
        const o = scoreEntry(e, series.bars, benchmark === sym ? null : bench, h);
        if (!o) continue;
        e.o = { ...(e.o ?? {}), [key]: { r: round6(o.r), x: o.x === null ? null : round6(o.x), at } };
        addToStats(card.horizons[key], e, o);
        scored++;
        changed = true;
      }
    }

    /* ---- 追記: 1 日 1 件・先勝ち。材料が半分も揃っていないセルは記録しない ---- */
    const last = series.bars[series.bars.length - 1];
    const already = ledger.entries.some((e) => e.d === today);
    if (!already && row.coverage >= 0.45 && last.c > 0) {
      ledger.entries.push({
        d: today,
        at,
        bar: dayOf(last.t),
        px: last.c,
        z: row.z,
        score: row.score,
        dir: row.direction,
        rank: row.rank,
        of: total,
        conv: row.conviction,
        cov: row.coverage,
        model: VERSION,
      });
      if (ledger.entries.length > FORECAST_MAX_ENTRIES) {
        ledger.entries = ledger.entries.slice(-FORECAST_MAX_ENTRIES);
      }
      card.recorded++;
      card.since = card.since ?? today;
      recorded++;
      changed = true;
    }

    if (changed) out[sym] = ledger;
  }
  if (recorded > 0 || scored > 0) card.updatedAt = at;
  return { ledgers: out, scorecard: card, recorded, scored };
}

function round6(x: number): number {
  return Math.round(x * 1e6) / 1e6;
}

/** パイプラインから呼ぶ。読み書きは今回取り直した proxy の分だけ */
export async function recordForecasts(
  env: Env,
  input: ForecastInput
): Promise<{ recorded: number; scored: number }> {
  if (!input.outlook) return { recorded: 0, scored: 0 };
  const symbols = input.outlook.all
    .map((r) => r.proxySymbol)
    .filter((s): s is string => !!s && input.fetched.has(s));
  if (symbols.length === 0) return { recorded: 0, scored: 0 };

  const keys = symbols.map((s) => LEDGER_PREFIX + s);
  const got = await kvMget<ForecastLedger>(env, keys);
  const existing: Record<string, ForecastLedger | undefined> = {};
  for (const s of symbols) existing[s] = got[LEDGER_PREFIX + s];
  const card = (await kvGet<Scorecard>(env, SCORECARD_KEY)) ?? emptyScorecard();

  const res = updateLedgers(input, existing, card);
  const entries: Record<string, unknown> = {};
  for (const [s, l] of Object.entries(res.ledgers)) entries[LEDGER_PREFIX + s] = l;
  if (Object.keys(entries).length > 0) {
    entries[SCORECARD_KEY] = res.scorecard;
    await kvMput(env, entries);
  }
  return { recorded: res.recorded, scored: res.scored };
}

export async function loadLedger(env: Env, symbol: string): Promise<ForecastLedger | null> {
  return kvGet<ForecastLedger>(env, LEDGER_PREFIX + symbol);
}

function pooledCorrelation(s: HorizonStats): number | null {
  const n = s.nExcess;
  if (n < 3) return null;
  const cov = s.szx - (s.sz * s.sx) / n;
  const vz = s.szz - (s.sz * s.sz) / n;
  const vx = s.sxx - (s.sx * s.sx) / n;
  if (!(vz > 1e-12) || !(vx > 1e-12)) return null;
  return Math.max(-1, Math.min(1, cov / Math.sqrt(vz * vx)));
}

const ratio = (a: number, b: number) => (b > 0 ? Math.round((a / b) * 1e4) / 1e4 : null);

/** 画面・API 向けに集計を読みやすい形へ直す */
export function summarizeScorecard(card: Scorecard) {
  const horizons = FORECAST_HORIZONS.map((h) => {
    const s = card.horizons[`h${h}`];
    const corr = pooledCorrelation(s);
    return {
      horizonDays: h,
      scored: s.n,
      scoredWithBenchmark: s.nExcess,
      up: { n: s.up.n, hitRate: ratio(s.up.hits, s.up.n), meanExcess: ratio(s.up.sumExcess, s.up.n) },
      down: { n: s.down.n, hitRate: ratio(s.down.hits, s.down.n), meanExcess: ratio(s.down.sumExcess, s.down.n) },
      neutral: { n: s.neutral.n, meanExcess: ratio(s.neutral.sumExcess, s.neutral.n) },
      zExcessCorrelation: corr === null ? null : Math.round(corr * 1e4) / 1e4,
    };
  });
  return {
    schema: card.schema,
    since: card.since,
    updatedAt: card.updatedAt,
    recorded: card.recorded,
    horizons,
    method:
      "セクター代表 ETF ごとに、価格を取り直した実行で 1 日 1 件の予測を記録 (書き換えない)。" +
      "起点は予測時に見えていた終値の次のバーの終値。超過リターンは同じ暦日区間の地域ベンチマーク対比。" +
      "hitRate は up なら超過 > 0、down なら超過 < 0 の割合。zExcessCorrelation は合成 Z と超過リターンのプール相関。",
    caveats: [
      "予測は毎日出るので実現リターンの区間が大きく重なる。件数は独立な標本数ではなく、有意性は言えない。",
      "記録開始日より前の成績は存在しない。過去に遡って作り直すこともしない。",
      "取引コスト・執行の制約を引いていない。これは運用成績ではなく、順位の記述がその後どうなったかの記録。",
    ],
  };
}

export async function loadScorecardSummary(env: Env) {
  const card = (await kvGet<Scorecard>(env, SCORECARD_KEY)) ?? emptyScorecard();
  return summarizeScorecard(card);
}
