import { REGION_META, SECTOR_META, UNIVERSE, VERSION } from "./config/index.ts";
import { STALE_AFTER_DAYS, isStale } from "./pipeline.ts";
import type { InstrumentRecord, OutlookBoard, Snapshot } from "./types.ts";

/**
 * アトラス — 全銘柄の「地形」を 1 往復で配る読み取り専用の束。
 *
 * ## なぜ束で配るか (プライバシー)
 *
 * 保有銘柄の分析をしたい利用者が `/api/compare?symbols=…` を
 * 呼ぶと、**何を保有しているか** がクエリ文字列としてこの Worker に届く。
 * アクセスログにも残る。それを避けるため、ここでは問い合わせの中身に依らず
 * 全銘柄を同じ形で返す。利用者は手元で自分の保有と突き合わせる。
 * QAIZ 側には「誰が何を持っているか」が一切伝わらない。
 *
 * ## 形
 *
 * 行は列指向 (cols + rows) で持つ。1,000 銘柄を超えてもキー名を繰り返さないので、
 * オブジェクトの配列の半分以下の大きさになる。
 *
 * 取れなかった値は null (0 ではない)。鮮度は銘柄ごとに barDate で開示し、
 * 古い銘柄は stale = 1 を立てる (factor 系の値は null になっている)。
 *
 * これは記述であって、予測でも売買の推奨でもない。
 */

export const ATLAS_SCHEMA = "qaiz.atlas/1";

export const ATLAS_COLS = [
  "symbol", "nameJa", "region", "sector", "industry", "assetClass", "role", "currency",
  "last", "barDate", "stale",
  "r1d", "r1m", "r3m", "r12m",
  "vol252", "beta", "benchmark", "maxDrawdown",
  "above200", "rsi14", "rangePos52w",
  "composite", "fValue", "fQuality", "fMomentum", "fGrowth", "fLowVol",
  "factorCoverage", "rankGroup", "rank", "peerCount",
] as const;

export type AtlasCol = (typeof ATLAS_COLS)[number];
export type AtlasCell = string | number | null;

const r4 = (x: number | null | undefined): number | null =>
  typeof x === "number" && Number.isFinite(x) ? Math.round(x * 1e4) / 1e4 : null;

export function atlasRow(rec: InstrumentRecord, now: number): AtlasCell[] {
  const i = rec.instrument;
  const f = rec.factors;
  const above = rec.technicals.ma.above.sma200;
  const row: Record<AtlasCol, AtlasCell> = {
    symbol: i.symbol,
    nameJa: i.nameJa,
    region: i.region,
    sector: i.sector,
    industry: i.industry ?? null,
    assetClass: i.assetClass,
    role: i.role,
    currency: rec.price.currency || i.currency,
    last: r4(rec.price.last),
    barDate: rec.dataQuality.lastBarDate,
    stale: isStale(rec, now) ? 1 : 0,
    r1d: r4(rec.price.r1d),
    r1m: r4(rec.price.r1m),
    r3m: r4(rec.price.r3m),
    r12m: r4(rec.price.r12m),
    vol252: r4(rec.risk.vol252),
    beta: r4(rec.risk.beta),
    benchmark: REGION_META[i.region]?.benchmark ?? null,
    maxDrawdown: r4(rec.risk.maxDrawdown),
    above200: above === null ? null : above ? 1 : 0,
    rsi14: r4(rec.technicals.rsi14),
    rangePos52w: r4(rec.price.rangePosition52w),
    composite: r4(f?.composite),
    fValue: r4(f?.value),
    fQuality: r4(f?.quality),
    fMomentum: r4(f?.momentum),
    fGrowth: r4(f?.growth),
    fLowVol: r4(f?.lowVol),
    factorCoverage: r4(f?.coverage),
    rankGroup: f?.rankGroup ?? null,
    rank: f?.rank ?? null,
    peerCount: f?.peerCount ?? null,
  };
  return ATLAS_COLS.map((c) => row[c]);
}

type Meta = Omit<Snapshot, "records" | "outlook">;

export function buildAtlas(
  meta: Meta,
  records: Record<string, InstrumentRecord>,
  outlook: OutlookBoard | null,
  forecasts: unknown,
  now: number = Date.now(),
  physical: unknown = null
) {
  const rows = UNIVERSE.map((i) => records[i.symbol])
    .filter((r): r is InstrumentRecord => !!r)
    .map((r) => atlasRow(r, now));

  return {
    schema: ATLAS_SCHEMA,
    version: VERSION,
    generatedAt: meta.generatedAt,
    note:
      "全銘柄を同じ形で返す読み取り専用の束。記述であって予測でも売買の推奨でもない。" +
      "null は取得できなかった値 (0 ではない)。stale=1 の銘柄は順位から外してある。",
    staleAfterDays: STALE_AFTER_DAYS,
    universeSize: UNIVERSE.length,
    covered: rows.length,
    quality: meta.meta.quality ?? null,
    regions: Object.fromEntries(
      Object.entries(REGION_META).map(([id, m]) => [id, { nameJa: m.nameJa, benchmark: m.benchmark }])
    ),
    sectors: Object.fromEntries(
      Object.entries(SECTOR_META).map(([id, m]) => [id, { nameJa: m.nameJa }])
    ),
    regime: meta.regime,
    breadth: meta.breadth,
    correlation: meta.correlation
      ? {
          symbols: meta.correlation.symbols,
          labels: meta.correlation.labels,
          observations: meta.correlation.observations,
          meanPairwise: meta.correlation.meanPairwise,
          pc1Share: meta.correlation.pc1Share,
          clusters: meta.correlation.clusters,
        }
      : null,
    outlook: outlook
      ? {
          asOf: outlook.asOf,
          horizon: outlook.horizon,
          method: outlook.method,
          rows: outlook.all,
        }
      : null,
    forecasts,
    /** 現実世界の観測ボード (仮説・未検証。src/physical/board.ts)。まだ無ければ null */
    physical,
    cols: ATLAS_COLS,
    rows,
  };
}
