import {
  AI_CALL_RESERVE,
  DEFAULT_FETCH_BUDGET,
  DEFAULT_SHARDS,
  REGION_META,
  SECTOR_META,
  UNIVERSE,
  VERSION,
  getInstrument,
  sectorCells,
  shardUniverse,
} from "./config/index.ts";
import { aiSentiment, matchHeadlines } from "./ai/sentiment.ts";
import { generateNewsBrief, ruleBasedBrief } from "./ai/brief.ts";
import type { BriefContext } from "./ai/brief.ts";
import { FetchBudget, mapWithConcurrency } from "./datasources/http.ts";
import { fetchNews } from "./datasources/rss.ts";
import { fetchStooqDaily } from "./datasources/stooq.ts";
import {
  createYahooSession,
  fetchYahooChart,
  fetchYahooQuoteSummary,
} from "./datasources/yahoo.ts";
import { prunePit, recordPitObservations } from "./pit.ts";
import { buildSectorAggregates } from "./analytics/aggregate.ts";
import { computeBreadth } from "./analytics/breadth.ts";
import { correlationMatrix } from "./analytics/correlation.ts";
import {
  GROWTH_METRICS,
  QUALITY_METRICS,
  VALUATION_METRICS,
  buildScorecards,
  migrateStoredFundamentals,
} from "./analytics/fundamentals.ts";
import {
  EQUITY_MIN_COVERAGE,
  FUND_MIN_COVERAGE,
  computeFactors,
  parseWeights,
} from "./analytics/factors.ts";
import { recordForecasts } from "./forecast.ts";
import { computeQuality } from "./quality.ts";
import { buildOutlook } from "./analytics/outlook.ts";
import { computeRegime, computeRegionalTrends } from "./analytics/regime.ts";
import { computePriceSummary } from "./analytics/returns.ts";
import { computeRisk } from "./analytics/risk.ts";
import { rotationPoint } from "./analytics/rotation.ts";
import { generateSignals } from "./analytics/signals.ts";
import { computeTechnicals, sparkline } from "./analytics/technicals.ts";
import {
  CorruptValueError,
  kvGet,
  kvPut,
  loadMeta,
  loadRecordsWithSource,
  loadSeries,
  loadSession,
  nextShard,
  saveMeta,
  saveOutlook,
  saveRecords,
  saveSeries,
  saveSession,
} from "./storage.ts";
import type {
  Breadth,
  Env,
  Instrument,
  InstrumentRecord,
  NewsBrief,
  NewsItem,
  RegionId,
  RotationPoint,
  SentimentResult,
  Series,
  Snapshot,
} from "./types.ts";

/**
 * 収集 → 分析 → 集計 → 保存のパイプライン。
 *
 * 全銘柄を毎回取りに行くことはできない (Workers 無料プランは 1 実行あたり
 * サブリクエスト 50 本、CPU も ms 単位で有限)。そこでユニバースをシャードに
 * 割り、cron が回るたびに 1 シャードずつ更新する。価格系列は DO に残るので、
 * 更新していない銘柄も相関・ローテーション・ランキングには参加できる。
 *
 * 副作用として「銘柄ごとに鮮度が違う」状態になるが、これは隠すべきでは
 * ないので record.asOf と dataQuality.lastBarDate をそのまま UI に出す。
 */

const SENTIMENT_MAX_CALLS = 6;

/**
 * ニュースと AI を回す間隔 (シャード番号がこの倍数の回だけ)。15 分 × 4 = 1 時間に 1 回。
 *
 * 以前は毎回 (15 分ごと) RSS 8 本と AI 最大 7 回を使っていた。見出しは 15 分では
 * ほとんど変わらないので、その 15 本を 4 回に 3 回は「指数・マクロ・セクター代表の
 * 取り直し」に回す。シャードの大きさは変えないので、全銘柄の一巡 (約 24 時間) は延びない。
 */
export const NEWS_EVERY = 4;

/** 回していない回に、前回の結果を引き継いでよい最大の古さ */
const NEWS_MAX_AGE_MS = 3 * 3600_000;

const HOT_CURSOR_KEY = "cursor:hot:v1";
/** 中断した回の記録 (前回のレコードを読めなかった等)。/api/quality で見える */
export const LAST_FAILURE_KEY = "run:last-failure:v1";

/**
 * 指数・マクロ・セクター代表 (約 100 本)。個別株と同じ 24 時間周期で回すと、
 * 「米国が引けて 46 分経っても S&P 500 が前日の終値のまま」になる (2026-11-14 に実際に
 * 起きた)。レジーム・ローテーション・見通しはこの 100 本だけで決まるので、ここだけ速く回す。
 */
export function hotList(universe: Instrument[] = UNIVERSE): Instrument[] {
  return universe
    .filter((i) => i.role === "benchmark" || i.role === "macro" || i.role === "sector-proxy")
    .sort((a, b) => (a.priority ?? 5) - (b.priority ?? 5) || a.symbol.localeCompare(b.symbol));
}

/** カーソル位置から、今回のシャードに入っていないものを最大 n 本選ぶ */
export function pickHot(
  hot: Instrument[],
  cursor: number,
  n: number,
  exclude: Set<string>
): { picked: Instrument[]; next: number } {
  const picked: Instrument[] = [];
  if (hot.length === 0 || n <= 0) return { picked, next: cursor };
  let i = ((cursor % hot.length) + hot.length) % hot.length;
  let steps = 0;
  while (picked.length < n && steps < hot.length) {
    const inst = hot[i];
    if (!exclude.has(inst.symbol)) picked.push(inst);
    i = (i + 1) % hot.length;
    steps++;
  }
  return { picked, next: i };
}

/** 価格系列を DO から一度に読む本数 (1 本 ~25 KB。メモリを食い過ぎない大きさ) */
const SERIES_LOAD_CHUNK = 60;

/** 相関行列に使う銘柄 */
const CORR_SYMBOLS = [
  "XLK", "XLF", "XLE", "XLV", "XLY", "XLP", "XLU", "XLI", "XLB", "XLRE", "XLC",
  "SMH", "GLD", "TLT", "HYG", "BTC-USD", "^GSPC", "^N225", "^STOXX50E", "EEM",
];

function envInt(v: string | undefined, fallback: number): number {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
}

/**
 * 例外を診断ラベルに落とす。
 *
 * meta.errors は認証なしの /api/meta から読めるので、例外オブジェクトを
 * そのまま文字列化して積んではいけない。取り出すのは種別とメッセージだけに
 * 限定し、スタックや内部パスが混ざる経路を作らない。
 * (`String(e)` は現状 name: message になるが、それに依存せず明示的に絞る。)
 */
function errorLabel(e: unknown, max = 80): string {
  const raw = e instanceof Error ? `${e.name}: ${e.message}` : "unknown error";
  return raw.replace(/\s+/g, " ").slice(0, max);
}

/** ファンダメンタルズを取りに行く価値がある銘柄か */
function wantsFundamentals(inst: Instrument): boolean {
  // 指数・為替・商品・ETF には PER も ROE も無い。取りに行くだけ予算の無駄。
  return inst.assetClass === "equity";
}

async function fetchOne(
  inst: Instrument,
  budget: FetchBudget,
  errors: string[]
): Promise<Series | null> {
  if (!budget.take(`chart:${inst.symbol}`)) return null;
  try {
    const s = await fetchYahooChart(inst.symbol);
    if (s) {
      if (!currencyMatches(inst.currency, s.currency)) {
        // シンボルが別の銘柄 (別市場・上場廃止後の再利用) を指している疑い。
        // 名前の付いた別物の価格を流すより、取れなかったことにするほうが安全。
        errors.push(`currency-mismatch:${inst.symbol}:${s.currency}≠${inst.currency}`);
        return null;
      }
      return { ...s, currency: s.currency || inst.currency };
    }
  } catch (e) {
    errors.push(`yahoo:${inst.symbol}:${errorLabel(e)}`);
  }
  if (inst.stooq && budget.take(`stooq:${inst.symbol}`)) {
    try {
      const s = await fetchStooqDaily(inst.stooq, inst.symbol, inst.currency);
      if (s) return s;
    } catch (e) {
      errors.push(`stooq:${inst.symbol}:${errorLabel(e)}`);
    }
  }
  errors.push(`no-price:${inst.symbol}`);
  return null;
}

/**
 * ユニバースに書いた通貨と、データ源が返した通貨が整合するか。
 *
 * ユニバースのシンボルは開発環境から実在確認できない (CLAUDE.md の UNVERSIFIED
 * 扱い)。シンボルの書き間違いで **別の銘柄** を掴むと、名前だけ正しい
 * 嘘の系列ができる。通貨は安く確かめられる一致条件なので、ここで落とす。
 *  - 大文字小文字は無視する (LSE は "GBp" = ペンス建てで返る)
 *  - データ源が通貨を返さなければ判定しない (欠損は不一致ではない)
 */
export function currencyMatches(expected: string, got: string | null | undefined): boolean {
  if (!got || !expected) return true;
  return got.toUpperCase() === expected.toUpperCase();
}

/** 1 銘柄の分析 (価格系列だけから決まる部分) */
export function analyzeInstrument(
  inst: Instrument,
  series: Series,
  benchmark: Series | null
): InstrumentRecord {
  const bars = series.bars;
  const price = computePriceSummary(bars, series.currency || inst.currency);
  const technicals = computeTechnicals(bars);
  const useBenchmark =
    benchmark && benchmark.symbol !== inst.symbol ? benchmark : null;
  const risk = computeRisk(bars, useBenchmark?.bars ?? null, useBenchmark?.symbol ?? null);

  const warnings: string[] = [];
  if (bars.length < 252) warnings.push(`価格データが${bars.length}本のみ (1年未満の指標は算出不可)`);
  if (series.source === "stooq") warnings.push("Stooq由来: 配当調整なし。配当込みリターンとは差が出る");

  // asOf は **価格を取得した時刻**。以前は分析した時刻を入れていたので、保存済みの系列を
  // 再計算しただけで「更新時刻は新しいのに価格は古い」レコードができていた。
  const fetchedAt = series.fetchedAt || new Date().toISOString();
  return {
    instrument: inst,
    asOf: fetchedAt,
    price,
    technicals,
    risk,
    fundamentals: null,
    consensus: null,
    valuation: null,
    quality: null,
    growth: null,
    factors: null,
    signals: [],
    spark: sparkline(bars, 120),
    dataQuality: {
      bars: bars.length,
      priceSource: series.source,
      fundamentalsSource: null,
      lastBarDate: new Date(bars[bars.length - 1].t * 1000).toISOString().slice(0, 10),
      fetchedAt,
      processedAt: new Date().toISOString(),
      warnings,
    },
  };
}

/**
 * クロスセクションの後処理。
 *
 * スコアカードは **セクター単位** のピア群で作る (PER の水準はセクターで
 * まったく違うため)。ファクター合成はユニバース全体で行う — value/quality/
 * growth は既にセクター内相対に直っているので、そのまま横に並べてよい。
 */
/** 最後のバーがこの日数より古い銘柄は、横断比較 (順位) から外す */
export const STALE_AFTER_DAYS = 10;

/**
 * 価格が古すぎるか。
 *
 * 暦日 10 日は、週末 + 大型連休 (春節・ゴールデンウィーク) をまたいでも
 * 普通に更新されていれば超えない長さ。これを超えるのは、取得に失敗し続けて
 * いるか、上場廃止・売買停止の疑いがある銘柄。
 */
export function isStale(rec: InstrumentRecord, now: number): boolean {
  const t = Date.parse(`${rec.dataQuality.lastBarDate}T00:00:00Z`);
  return !Number.isFinite(t) || now - t > STALE_AFTER_DAYS * 86_400_000;
}

const STALE_WARNING = `価格が ${STALE_AFTER_DAYS} 日以上更新されていないため、順位から除外`;

/**
 * エラーの種類別件数。種類はラベルの ":" より前 (yahoo / stooq / no-price / fundamentals …)。
 * 予算切れは FetchBudget が別に数えた総数を "budget-skip" に入れる (標本の上限で切れないように)
 */
export function summarizeErrors(errors: string[], budgetSkipped = 0): Record<string, number> {
  const out: Record<string, number> = {};
  for (const e of errors) {
    const k = e.split(":")[0] || "unknown";
    out[k] = (out[k] ?? 0) + 1;
  }
  if (budgetSkipped > 0) out["budget-skip"] = (out["budget-skip"] ?? 0) + budgetSkipped;
  return out;
}

export function applyCrossSection(
  records: Record<string, InstrumentRecord>,
  weightsJson: string | undefined,
  opts: { now?: number } = {}
): void {
  const all = Object.values(records);
  // 鮮度の検査は now を渡されたときだけ行う (本番のパイプラインは必ず渡す)。
  // 古い価格のまま順位表に残すと、止まった銘柄が「低ボラ・安定」に見えて上位に来る。
  const stale = new Set<string>();
  if (opts.now !== undefined) {
    for (const r of all) {
      const w = r.dataQuality.warnings.filter((x) => x !== STALE_WARNING);
      if (isStale(r, opts.now)) {
        stale.add(r.instrument.symbol);
        w.push(STALE_WARNING);
      }
      r.dataQuality.warnings = w;
    }
  }
  const usable = (r: InstrumentRecord) => !stale.has(r.instrument.symbol);
  // 個別株とファンドは土俵を分ける (測れる因子の数が違う)
  const equities = all.filter((r) => r.instrument.role === "constituent" && usable(r));
  const funds = all.filter((r) => r.instrument.role === "sector-proxy" && usable(r));

  // --- セクター単位のスコアカード ---
  const bySector = new Map<string, InstrumentRecord[]>();
  for (const r of all) {
    // Reused records can still carry yesterday's scorecards. Remove them before
    // forming the peer pool so stale prices cannot distort fresh valuations.
    r.valuation = null;
    r.quality = null;
    r.growth = null;
    if (!r.fundamentals || !usable(r)) continue;
    const key = r.instrument.sector;
    const list = bySector.get(key) ?? [];
    list.push(r);
    bySector.set(key, list);
  }
  // ピアが少なすぎるセクターは全銘柄をピアにする。3 銘柄で Z を取ると
  // 「3 位だから最下位」という無意味なスコアになる。
  const globalPool = all.filter((r) => r.fundamentals && usable(r));
  for (const [, list] of bySector) {
    const peers = list.length >= 6 ? list : globalPool;
    const inputs = peers.map((r) => ({
      symbol: r.instrument.symbol,
      fundamentals: r.fundamentals,
      consensus: r.consensus,
    }));
    const val = buildScorecards(inputs, VALUATION_METRICS);
    const qua = buildScorecards(inputs, QUALITY_METRICS);
    const gro = buildScorecards(inputs, GROWTH_METRICS);
    for (const r of list) {
      const s = r.instrument.symbol;
      r.valuation = val.get(s) ?? null;
      r.quality = qua.get(s) ?? null;
      r.growth = gro.get(s) ?? null;
    }
  }

  // --- ファクター合成 (土俵ごと) ---
  const weights = parseWeights(weightsJson);
  const toInput = (r: InstrumentRecord) => ({
    symbol: r.instrument.symbol,
    price: r.price,
    risk: r.risk,
    valuation: r.valuation,
    quality: r.quality,
    growth: r.growth,
    technicalScore: r.technicals.compositeScore,
    above200dma: r.technicals.ma.above.sma200,
  });
  for (const r of all) r.factors = null;
  const eqFactors = computeFactors(equities.map(toInput), weights, {
    group: "equity",
    minCoverage: EQUITY_MIN_COVERAGE,
  });
  for (const r of equities) r.factors = eqFactors.get(r.instrument.symbol) ?? null;
  const fundFactors = computeFactors(funds.map(toInput), weights, {
    group: "fund",
    minCoverage: FUND_MIN_COVERAGE,
  });
  for (const r of funds) r.factors = fundFactors.get(r.instrument.symbol) ?? null;

  // --- シグナル (スコアカードが揃ってから) ---
  for (const r of all) {
    r.signals = generateSignals({
      price: r.price,
      technicals: r.technicals,
      risk: r.risk,
      fundamentals: r.fundamentals,
      consensus: r.consensus,
      valuation: r.valuation,
      quality: r.quality,
      growth: r.growth,
      factors: r.factors,
    });
  }
}

/**
 * セクターごとのニュースセンチメント (AI 呼び出し数を抑えるため上位のみ)。
 *
 * Workers AI の呼び出しもサブリクエストを 1 本消費する。予算を通さずに
 * 呼ぶと、価格取得と合わせて無料プランの上限 (50本/実行) を静かに超える。
 */
async function computeSentiment(
  env: Env,
  news: NewsItem[],
  budget: FetchBudget,
  maxCalls: number
): Promise<Map<string, SentimentResult>> {
  const out = new Map<string, SentimentResult>();
  const cells = sectorCells().filter((c) => c.region === "US" || c.region === "JP");
  let calls = 0;
  for (const cell of cells) {
    const meta = SECTOR_META[cell.sector];
    const headlines = matchHeadlines(news, meta.keywords);
    if (headlines.length === 0) continue;
    const key = `${cell.region}/${cell.sector}`;
    if (calls >= maxCalls) break;
    if (!budget.takeReserved(`ai-sentiment:${key}`)) break;
    out.set(key, await aiSentiment(env, meta.nameEn, headlines));
    calls++;
  }
  return out;
}

export interface PipelineOptions {
  /** 指定シャードだけを更新する (未指定ならカーソルを進める) */
  shard?: number;
  /** 全銘柄の分析を再計算する。CPU を食うので手動実行向け */
  recomputeAll?: boolean;
}

export async function runPipeline(
  env: Env,
  opts: PipelineOptions = {}
): Promise<Snapshot> {
  const started = Date.now();
  // 段階ごとの壁時計 (ZERO-009)。区切りごとに前回からの差を記録する
  const phaseMs: Record<string, number> = {};
  let phaseAt = started;
  const phase = (name: string) => {
    const t = Date.now();
    phaseMs[name] = (phaseMs[name] ?? 0) + (t - phaseAt);
    phaseAt = t;
  };
  const errors: string[] = [];
  const shards = envInt(env.SHARDS, DEFAULT_SHARDS);
  // AI 呼び出し (セクターセンチメント最大 6 + 概況要約 1) の枠を先に取り置く。
  // 価格取得に先着で食われると、概況の要約が毎回出なくなる。
  const shard = opts.shard !== undefined ? opts.shard : await nextShard(env, shards);
  const targets = shardUniverse(shard, shards);
  const prevMeta = await loadMeta(env).catch(() => null);

  // ニュースと AI は 4 回に 1 回。前回の結果が無い・古すぎるときは今回回す。
  const prevNewsAge = prevMeta?.newsBrief?.asOf ? started - Date.parse(prevMeta.newsBrief.asOf) : Infinity;
  const newsRun = shard % NEWS_EVERY === 0 || !prevMeta || !(prevNewsAge < NEWS_MAX_AGE_MS);
  const budget = new FetchBudget(
    envInt(env.FETCH_BUDGET, DEFAULT_FETCH_BUDGET),
    newsRun ? AI_CALL_RESERVE : 0
  );

  /* ---------- 1. ニュース ---------- */
  const news = newsRun
    ? await fetchNews(budget).catch(() => [] as NewsItem[])
    : prevMeta?.news ?? [];

  phase("setup+news");
  /* ---------- 2. Yahoo セッション (ファンダ取得用) ---------- */
  let session = await loadSession(env).catch(() => null);
  const needFundamentals = targets.some(wantsFundamentals);
  if (!session && needFundamentals && budget.take("yahoo-session", 2)) {
    session = await createYahooSession();
    if (session) await saveSession(env, session).catch(() => {});
    else errors.push("yahoo:crumb取得に失敗 — 今回はファンダメンタルズ無しで続行");
  }

  phase("yahoo-session");
  /* ---------- 3. 価格の取得 ---------- */
  const fetched = await mapWithConcurrency(targets, 4, (inst) =>
    fetchOne(inst, budget, errors)
  );
  const fetchedSeries = new Map<string, Series>();
  for (const s of fetched) if (s) fetchedSeries.set(s.symbol, s);

  phase("prices");
  /* ---------- 4. ファンダメンタルズ ---------- */
  const fundamentals = new Map<
    string,
    { fundamentals: NonNullable<InstrumentRecord["fundamentals"]> | null; consensus: InstrumentRecord["consensus"] }
  >();
  if (session) {
    const wants = targets.filter((i) => wantsFundamentals(i) && fetchedSeries.has(i.symbol));
    await mapWithConcurrency(wants, 3, async (inst) => {
      if (!budget.take(`fundamentals:${inst.symbol}`)) return;
      try {
        const qs = await fetchYahooQuoteSummary(inst.symbol, session!);
        if (qs) fundamentals.set(inst.symbol, qs);
        else errors.push(`fundamentals:${inst.symbol}:取得不可`);
      } catch (e) {
        errors.push(`fundamentals:${inst.symbol}:${errorLabel(e, 60)}`);
      }
    });
  }

  phase("fundamentals");
  /* ---------- 4.2 指数・マクロ・セクター代表の取り直し ----------
   * シャードとファンダを取り終えて余った予算を使う (2 本は Stooq への退避用に残す)。
   * ニュースを回さない回は 15 本ほど余るので、約 100 本が 2 時間あまりで一巡する。 */
  let hotRefreshed = 0;
  const hotBudget = Math.max(0, budget.remaining - (newsRun ? AI_CALL_RESERVE : 0) - 2);
  if (hotBudget > 0) {
    const cursor = (await kvGet<number>(env, HOT_CURSOR_KEY).catch(() => null)) ?? 0;
    const { picked, next } = pickHot(hotList(), cursor, hotBudget, new Set(targets.map((t) => t.symbol)));
    const got = await mapWithConcurrency(picked, 4, (inst) => fetchOne(inst, budget, errors));
    for (const s of got) {
      if (!s) continue;
      fetchedSeries.set(s.symbol, s);
      hotRefreshed++;
    }
    await kvPut(env, HOT_CURSOR_KEY, next).catch((e) => { errors.push(`save-hot-cursor:${errorLabel(e, 60)}`); });
  }
  // 価格系列の保存失敗も数える (黙殺していた: 再検証の指摘)。失敗した系列は次回の分析で古い系列が使われる
  await Promise.all([...fetchedSeries.values()].map((s) => saveSeries(env, s).catch((e) => {
    errors.push(`save-series:${s.symbol}:${errorLabel(e, 60)}`);
  })));

  /* ---------- 4.5 PIT ジャーナルへの記録 ----------
   *
   * **今回実際に取得した観測だけ**を記録する。前回から引き継いだ値を
   * 混ぜてはいけない — 引き継ぎ値に今の時刻を付けると observed_at が嘘になり、
   * Point-in-Time データとしての価値が消える。
   *
   * ここが研究ラボとの接続点になる。予想PER・目標株価・レーティングは
   * 後から過去分を取り直せないので、見たときに残さないと永久に失われる。
   * 詳細は src/pit.ts の冒頭を参照。 */
  let pitWritten = 0;
  if (fundamentals.size > 0) {
    try {
      pitWritten = await recordPitObservations(
        env,
        [...fundamentals.entries()].map(([symbol, v]) => ({
          symbol,
          fundamentals: v.fundamentals,
          consensus: v.consensus,
        }))
      );
    } catch (e) {
      errors.push(`pit:${errorLabel(e, 60)}`);
    }
  }
  // 保持期限を過ぎた日付を少しずつ掃除する。失敗しても分析は続ける。
  const pruned = await prunePit(env).catch((e) => {
    errors.push(`pit-prune:${errorLabel(e, 60)}`);
    return { deleted: 0, cutoff: "" };
  });

  phase("hot+pit");
  /* ---------- 5. 分析 ----------
   *
   * 以前は毎回 DO から **全銘柄の** 価格系列を読んでいた。~850 銘柄だと
   * 20 MB 超の JSON を毎回パースすることになり、無料枠の CPU とメモリに収まらない。
   * 今回取り直していない銘柄は前回の分析結果を使い回すので、系列が要るのは
   *   - ベンチマーク (今回取った銘柄の β・相関の基準)
   *   - 相関行列の対象
   *   - 前回の結果が無い (or 全再計算する) 銘柄
   * だけ。これらだけを小分けに読む。 */
  // 読み込みの失敗を「空のストア」として扱わない。以前は空として進み、このシャード以外の全銘柄を
  // ファンダなしで作り直して保存し、保存済みのデータを上書きしていた (独立検証の指摘)。
  // 失敗したら何も上書きせずに中断し、最後の正常なスナップショットを残す。
  // 価格系列はこの時点で保存済みなので、今回取得した価格は失われない
  //
  // ただし保存値そのものが壊れている (分割片の欠け) 場合は、中断し続けても直らず更新が永久に止まる
  // (再検証の 3 回目の指摘)。読めないデータは既に失われているので、価格系列から作り直し、
  // そのことを記録する (ファンダは巡回の中で取り直される)。一時的な読み込み失敗は中断のまま
  let loaded: Awaited<ReturnType<typeof loadRecordsWithSource>>;
  let recoveredFromCorruption = false;
  try {
    loaded = await loadRecordsWithSource(env);
  } catch (e) {
    if (e instanceof CorruptValueError) {
      const failure = { at: new Date().toISOString(), shard, stage: "records-corrupt-rebuilt", error: errorLabel(e, 120) };
      console.error("records store corrupt; rebuilding from price series", JSON.stringify(failure));
      await kvPut(env, LAST_FAILURE_KEY, failure).catch((w) => console.error("corruption record not saved", String(w)));
      errors.push(`records-corrupt:${failure.error}`);
      recoveredFromCorruption = true;
      loaded = { records: {}, legacy: false };
    } else {
    const failure = { at: new Date().toISOString(), shard, stage: "load-records", error: errorLabel(e, 120) };
    // 失敗した Durable Object に書くので、この記録も失われうる (再検証の指摘)。
    // ログ (wrangler tail / Workers のログ) には必ず出し、DO への記録はできる範囲で残す
    console.error("pipeline aborted", JSON.stringify(failure));
    await kvPut(env, LAST_FAILURE_KEY, failure).catch((w) => console.error("abort record not saved", String(w)));
    throw new Error(`load-records failed; nothing overwritten (shard ${shard}): ${failure.error}`);
    }
  }
  const { records: previous, legacy: legacyRecords } = loaded;
  const records: Record<string, InstrumentRecord> = {};

  const benchSymbols = new Set<string>(["^GSPC"]);
  for (const r of Object.values(REGION_META)) benchSymbols.add(r.benchmark);
  const fixedSymbols = new Set<string>([...benchSymbols, ...CORR_SYMBOLS]);
  const baseSeries: Record<string, Series> = {};
  const fixedToLoad = [...fixedSymbols].filter((s) => !fetchedSeries.has(s));
  Object.assign(baseSeries, await loadSeries(env, fixedToLoad).catch(() => ({})));
  for (const [k, v] of fetchedSeries) baseSeries[k] = v;

  const benchOf = (inst: Instrument): Series | null =>
    baseSeries[REGION_META[inst.region]?.benchmark ?? "^GSPC"] ?? baseSeries["^GSPC"] ?? null;

  /* ---------- 7 (前半). ローテーション ----------
   * 系列が手元にある回だけ計算し、それ以外は前回の点を使い回す
   * (日次バーなので 1 サイクル分の遅れは許容範囲)。 */
  const prevRotation = new Map((prevMeta?.rotation ?? []).map((p) => [p.symbol, p]));
  const rotationBySymbol = new Map<string, RotationPoint>();
  const updateRotation = (inst: Instrument, s: Series) => {
    if (inst.role !== "sector-proxy") return;
    const bench = baseSeries[REGION_META[inst.region]?.benchmark ?? "^GSPC"];
    if (!bench || bench.symbol === inst.symbol) return;
    const p = rotationPoint(inst, s.bars, bench.bars);
    if (p) rotationBySymbol.set(inst.symbol, p);
  };

  const analyze = (inst: Instrument, series: Series) => {
    records[inst.symbol] = analyzeInstrument(inst, series, benchOf(inst));
    updateRotation(inst, series);
  };

  const needLoad: Instrument[] = [];
  for (const inst of UNIVERSE) {
    const prev = previous[inst.symbol];
    const fresh = fetchedSeries.get(inst.symbol);
    if (fresh) {
      // このシャードで取り直した銘柄だけ重い分析をやり直す
      analyze(inst, fresh);
    } else if (prev && !opts.recomputeAll) {
      records[inst.symbol] = { ...prev, instrument: inst };
    } else {
      needLoad.push(inst);
    }
  }
  for (let i = 0; i < needLoad.length; i += SERIES_LOAD_CHUNK) {
    const chunk = needLoad.slice(i, i + SERIES_LOAD_CHUNK);
    const missing = chunk.map((c) => c.symbol).filter((s) => !baseSeries[s]);
    const loaded = await loadSeries(env, missing).catch(() => ({} as Record<string, Series>));
    for (const inst of chunk) {
      const s = baseSeries[inst.symbol] ?? loaded[inst.symbol];
      if (s) analyze(inst, s);
    }
  }

  for (const inst of UNIVERSE) {
    const rec = records[inst.symbol];
    if (!rec) continue;
    const prev = previous[inst.symbol];
    const f = fundamentals.get(inst.symbol);
    if (f) {
      rec.fundamentals = f.fundamentals;
      rec.consensus = f.consensus;
      rec.dataQuality = {
        ...rec.dataQuality,
        fundamentalsSource: f.fundamentals?.source ?? null,
      };
    } else if (prev && !opts.recomputeAll) {
      // 今回取っていない銘柄は前回のファンダを引き継ぐ (四半期単位でしか
      // 動かない値なので、価格ほど鮮度は要らない)
      rec.fundamentals = rec.fundamentals ?? prev.fundamentals;
      rec.consensus = rec.consensus ?? prev.consensus;
      rec.dataQuality.fundamentalsSource =
        rec.dataQuality.fundamentalsSource ?? prev.dataQuality.fundamentalsSource;
    }
  }

  // 保存時の古い式で作ったファンダを、今の単位正規化で移行する (ZERO-011)。
  // 全レコードに当てる: 引き継いだ記録は { ...prev } で作られていてファンダが既に入っているので、
  // 引き継ぎの分岐の中で ?? を使うと移行が一度も走らなかった (独立検証で確認)。
  // 目印付き・補助単位でない記録には何もしない
  for (const rec of Object.values(records)) {
    if (rec.fundamentals) rec.fundamentals = migrateStoredFundamentals(rec.fundamentals, rec.price);
  }

  applyCrossSection(records, env.FACTOR_WEIGHTS, { now: started });

  /* ---------- 6. 集計 ---------- */
  // 回さない回は、前回のセクター集計に付いていた判定をそのまま使う (新しく作らない)
  const sentiment = newsRun
    ? await computeSentiment(env, news, budget, SENTIMENT_MAX_CALLS).catch(
        () => new Map<string, SentimentResult>()
      )
    : new Map<string, SentimentResult>(
        (prevMeta?.sectors ?? [])
          .filter((x) => x.sentiment)
          .map((x) => [`${x.region}/${x.sector}`, x.sentiment!] as [string, SentimentResult])
      );
  const sectors = buildSectorAggregates(records, sentiment);

  /* ---------- 7. ローテーション (後半) ---------- */
  const rotation: RotationPoint[] = [];
  for (const inst of UNIVERSE) {
    if (inst.role !== "sector-proxy") continue;
    const p = rotationBySymbol.get(inst.symbol) ?? prevRotation.get(inst.symbol);
    if (p) rotation.push(p);
  }

  /* ---------- 8. 市場の幅 ---------- */
  const list = Object.values(records);
  const breadth: Breadth[] = [];
  const globalBreadth = computeBreadth("グローバル", list);
  if (globalBreadth) breadth.push(globalBreadth);
  for (const region of ["US", "JP", "EU"] as RegionId[]) {
    const b = computeBreadth(
      REGION_META[region].nameJa,
      list.filter((r) => r.instrument.region === region)
    );
    if (b) breadth.push(b);
  }

  /* ---------- 9. レジーム ----------
   * 米国のトレンドには米国個別株の幅だけを渡す (世界全体の幅を混ぜない)。
   * 他地域は、その地域の指数と幅で別に判定する。 */
  const breadthOf = (region: RegionId) =>
    computeBreadth(
      REGION_META[region].nameJa,
      list.filter((r) => r.instrument.region === region)
    );
  const regionalTrends = computeRegionalTrends(
    records,
    (Object.keys(REGION_META) as RegionId[])
      .filter((region) => region !== "US" && REGION_META[region].benchmark !== "^GSPC")
      .map((region) => ({
        region,
        nameJa: REGION_META[region].nameJa,
        benchmark: REGION_META[region].benchmark,
        breadth: breadthOf(region),
      }))
  );
  const regime = computeRegime(records, breadthOf("US"), regionalTrends);

  phase("analysis");
  /* ---------- 9-b. ニュース概況の要約 ---------- *
   * レジームと幅が出てからでないと「数字と突き合わせた要約」が書けないので、
   * センチメント判定より後ろに置いている。AI が使えなくても必ず値を返す。
   */
  const briefContext: BriefContext = { regime, breadth, sectors };
  let newsBrief: NewsBrief;
  if (!newsRun && prevMeta?.newsBrief) {
    // 前回の要約を引き継ぐ。asOf は作った時刻のままなので、古さは画面で分かる
    newsBrief = prevMeta.newsBrief;
  } else if (budget.takeReserved("ai-brief")) {
    newsBrief = await generateNewsBrief(env, news, briefContext).catch((e) =>
      ruleBasedBrief(news, briefContext, `要約の生成に失敗: ${errorLabel(e, 40)}`)
    );
  } else {
    newsBrief = ruleBasedBrief(news, briefContext, "サブリクエスト予算切れで AI を呼べなかった");
  }

  phase("ai-brief");
  /* ---------- 9-c. セクター見通し ---------- *
   * 外部フェッチも AI も使わない純粋な計算。予算切れでも必ず出る。
   */
  const outlook = buildOutlook({ sectors, records, rotation, regime, news });

  /* ---------- 9-d. 予測履歴 ----------
   * 今回価格を取り直したセクター代表だけ、今日の予測を 1 件記録し (先勝ち)、
   * 満期が来た過去の予測を採点する。失敗しても分析は続ける。 */
  const forecasts = await recordForecasts(env, {
    outlook,
    fetched: fetchedSeries,
    benchSeries: baseSeries,
    benchmarkOf: (region) => REGION_META[region as RegionId]?.benchmark ?? "^GSPC",
    now: started,
  }).catch((e) => {
    errors.push(`forecast:${errorLabel(e, 60)}`);
    return { recorded: 0, scored: 0 };
  });

  /* ---------- 9-e. データ品質 ----------
   * 鮮度・市場への追随・怪しい値を集計する。各レコードの behindMarket もここで付く。 */
  const quality = computeQuality(records, UNIVERSE, started, isStale, STALE_AFTER_DAYS);

  /* ---------- 10. 相関 ---------- */
  const corrInputs = CORR_SYMBOLS
    .map((s) => ({ s, series: baseSeries[s], inst: getInstrument(s) }))
    .filter((x) => x.series && x.inst)
    .map((x) => ({ symbol: x.s, label: x.inst!.nameJa, bars: x.series!.bars }));
  const correlation = correlationMatrix(corrInputs, 126);

  phase("outlook+forecast+quality+correlation");
  /* ---------- 11. 保存 ---------- */
  const covered = Object.keys(records).length;
  const meta: Omit<Snapshot, "records" | "outlook"> = {
    generatedAt: new Date().toISOString(),
    version: VERSION,
    sectors,
    rotation,
    breadth,
    regime,
    correlation,
    news: news.slice(0, 60),
    newsBrief,
    meta: {
      universeSize: UNIVERSE.length,
      covered,
      shard,
      shards,
      fetches: budget.spent,
      aiModel: env.SENTIMENT_MODEL,
      dataSources: ["yahoo-finance", "stooq", "rss"],
      elapsedMs: Date.now() - started,
      errors: [], // 保存の結果まで含めてから下で埋める
      pit: { written: pitWritten, pruned: pruned.deleted },
      newsRefreshed: newsRun,
      hotRefreshed,
      quality,
      forecasts,
    },
  };

  // 見通しは柱の内訳を持つぶん重い。meta と同じ値に入れると DO の
  // 1 値あたりの上限 (128 KiB) に当たるので、別キーに分けて保存する。
  // 銘柄レコードは 1 銘柄 1 キーではなく束ねて保存する (DO 無料枠の書き込み行数対策。
  // storage.ts の冒頭を参照)。
  // 銘柄レコードを先に保存し、その成否を meta に書いてから meta を保存する。
  // 以前は 3 つを並行に保存していたので、レコードの保存失敗が meta の errors に入らず、
  // 新しい meta と古いレコードの組み合わせが「正常な更新」として公開されていた
  let recordsSaved = true;
  await saveRecords(env, records, { dropLegacy: legacyRecords }).catch((e) => {
    recordsSaved = false;
    errors.push(`save-records:${errorLabel(e, 60)}`);
    return 0;
  });
  phase("save-records");
  // 見通しも meta より先に保存し、成否を meta に書く。meta は最後に書く (確定の印)。
  // 以前は meta と並行に保存していたので、見通しだけ失敗しても meta は正常として保存され、失敗は残らなかった
  let outlookSaved = true;
  await saveOutlook(env, outlook).catch((e) => {
    outlookSaved = false;
    errors.push(`save-outlook:${errorLabel(e, 60)}`);
  });
  const allErrors = [...errors, ...budget.skipped.map((s) => `budget-skip:${s}`)];
  meta.meta.errors = allErrors.slice(0, 30);
  meta.meta.errorTotal = errors.length + budget.skippedCount;
  meta.meta.errorByKind = summarizeErrors(errors, budget.skippedCount);
  meta.meta.budgetSkippedTotal = budget.skippedCount;
  meta.meta.budgetSkippedByKind = { ...budget.skippedByKind };
  meta.meta.recordsSaved = recordsSaved;
  if (recoveredFromCorruption) meta.meta.recordsRebuiltFromCorruption = true;
  meta.meta.outlookSaved = outlookSaved;
  meta.meta.phaseMs = phaseMs;
  meta.meta.elapsedMs = Date.now() - started;
  await saveMeta(env, meta);

  return { ...meta, outlook, records };
}
