import test from "node:test";
import assert from "node:assert/strict";
import { runPipeline } from "../src/pipeline.ts";
import { AnalyticsStore, loadRecordsWithSource } from "../src/storage.ts";
import { DEFAULT_FETCH_BUDGET, DEFAULT_SHARDS, getInstrument, shardUniverse } from "../src/config/index.ts";
import type { Env, Fundamentals, Instrument, InstrumentRecord } from "../src/types.ts";
import { walk } from "./helpers.ts";

/**
 * パイプラインを外部ネットワーク無しで通す。
 *  - Yahoo chart は決定論的な系列を返す偽物
 *  - crumb / RSS / AI は全部失敗させる (失敗しても分析が出ることの確認を兼ねる)
 *  - 1 銘柄だけ **わざと別通貨** を返し、通貨照合で捨てられることを確かめる
 */

const MISMATCH_SYMBOL = "7203.T";

class MapStorage {
  data = new Map<string, unknown>();
  async get(k: string | string[]) {
    if (Array.isArray(k)) {
      const m = new Map<string, unknown>();
      for (const key of k) if (this.data.has(key)) m.set(key, this.data.get(key));
      return m;
    }
    return this.data.get(k);
  }
  async put(k: string | Record<string, unknown>, v?: unknown) {
    if (typeof k === "string") this.data.set(k, v);
    else for (const [key, val] of Object.entries(k)) this.data.set(key, val);
  }
  async delete(k: string | string[]) {
    if (Array.isArray(k)) return k.filter((key) => this.data.delete(key)).length;
    return this.data.delete(k);
  }
  async list(opts: { prefix?: string }) {
    const m = new Map<string, unknown>();
    for (const [k, v] of this.data) if (!opts.prefix || k.startsWith(opts.prefix)) m.set(k, v);
    return m;
  }
}

function seedOf(symbol: string): number {
  let h = 0;
  for (const c of symbol) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return h;
}

let externalFetches = 0;

function chartResponse(symbol: string): Response {
  const inst = getInstrument(symbol);
  const closes = walk(320, seedOf(symbol));
  const t0 = 1_700_000_000;
  const body = {
    chart: {
      result: [{
        meta: {
          symbol,
          shortName: symbol,
          currency: symbol === MISMATCH_SYMBOL ? "USD" : inst?.currency ?? "USD",
        },
        timestamp: closes.map((_, i) => t0 + i * 86400),
        indicators: {
          quote: [{ open: closes, high: closes, low: closes, close: closes, volume: closes.map(() => 1000) }],
          adjclose: [{ adjclose: closes }],
        },
      }],
      error: null,
    },
  };
  return new Response(JSON.stringify(body), { status: 200 });
}

const realFetch = globalThis.fetch;
function installFetch() {
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    externalFetches++;
    const url = String(input instanceof Request ? input.url : input);
    const m = /\/v8\/finance\/chart\/([^?]+)/.exec(url);
    if (m) return chartResponse(decodeURIComponent(m[1]));
    return new Response("not found", { status: 404 });
  }) as typeof fetch;
}

function makeEnv(): { env: Env; storage: MapStorage } {
  const storage = new MapStorage();
  const store = new AnalyticsStore({ storage });
  const stub = { fetch: (url: string, init?: RequestInit) => store.fetch(new Request(url, init)) };
  const env = {
    STORE: { idFromName: () => "id", get: () => stub },
    AI: { run: async () => { throw new Error("AI unavailable in test"); } },
    SENTIMENT_MODEL: "test",
    SHARDS: "auto",
    FETCH_BUDGET: String(DEFAULT_FETCH_BUDGET),
  } as unknown as Env;
  return { env, storage };
}

const shardOf = (symbol: string): number =>
  Array.from({ length: DEFAULT_SHARDS }, (_, s) => s).find((s) =>
    shardUniverse(s, DEFAULT_SHARDS).some((i) => i.symbol === symbol)
  )!;

test("パイプライン: 2 シャード回すと両方の銘柄が残り、予算内に収まる", async (t) => {
  installFetch();
  t.after(() => { globalThis.fetch = realFetch; });
  const { env, storage } = makeEnv();

  // A: S&P 500 (米国のベンチマーク) を含むシャード
  // B: XLK (米国のセクター代表) を含むシャード — ベンチマークは DO から読み直す必要がある
  // C: 通貨を食い違わせた銘柄を含むシャード — A/B の結果とローテーション点が残るか
  const shardA = shardOf("^GSPC");
  const shardB = shardOf("XLK");
  const shardC = shardOf(MISMATCH_SYMBOL);
  assert.equal(new Set([shardA, shardB, shardC]).size, 3, "テストの前提: 3 つのシャードが別々");

  externalFetches = 0;
  const a = await runPipeline(env, { shard: shardA });
  assert.equal(a.meta.shards, DEFAULT_SHARDS, "SHARDS=auto で自動分割数が使われていない");
  assert.ok(a.meta.fetches <= DEFAULT_FETCH_BUDGET, `予算超過 ${a.meta.fetches}`);
  assert.ok(externalFetches <= 50, `無料枠のサブリクエスト上限を超えた: ${externalFetches}`);
  assert.ok(
    !a.meta.errors.some((e) => e.startsWith("budget-skip:chart:")),
    `価格取得が予算切れで落ちた: ${a.meta.errors.filter((e) => e.startsWith("budget-skip")).join(",")}`
  );
  const symbolsA = shardUniverse(shardA, DEFAULT_SHARDS).map((i) => i.symbol);
  for (const s of symbolsA) assert.ok(a.records[s], `${s} の分析が無い`);

  const b = await runPipeline(env, { shard: shardB });
  // XLK の β/ローテーションは、今回取っていない ^GSPC を DO から読んで計算される
  assert.ok(b.records["XLK"]?.risk.beta != null, "ベンチマークが読み込まれず β が出ていない");
  assert.ok(b.rotation.some((p) => p.symbol === "XLK"), "XLK のローテーション点が出ていない");

  const c = await runPipeline(env, { shard: shardC });
  const symbolsB = shardUniverse(shardB, DEFAULT_SHARDS).map((i) => i.symbol);
  const symbolsC = shardUniverse(shardC, DEFAULT_SHARDS).map((i) => i.symbol);

  // 前のシャードの結果を使い回している (毎回全銘柄を読み直さない設計の確認)
  for (const s of [...symbolsA, ...symbolsB]) assert.ok(c.records[s], `前のシャードの ${s} が消えた`);
  for (const s of symbolsC.filter((x) => x !== MISMATCH_SYMBOL)) assert.ok(c.records[s], `${s} の分析が無い`);
  // 取り直していないセクター代表のローテーション点も残る
  assert.ok(c.rotation.some((p) => p.symbol === "XLK"), "取り直していない XLK のローテーション点が消えた");

  // 通貨が食い違う銘柄は捨てられ、理由が残る
  assert.equal(c.records[MISMATCH_SYMBOL], undefined, "通貨の合わない系列が採用された");
  assert.ok(c.meta.errors.some((e) => e.startsWith(`currency-mismatch:${MISMATCH_SYMBOL}`)));

  // 保存形式: 束ねた records:v2 だけ。旧形式の rec: は作らない
  assert.equal([...storage.data.keys()].filter((k) => k.startsWith("rec:")).length, 0);
  const stored = await loadRecordsWithSource(env);
  assert.equal(stored.legacy, false);
  assert.equal(Object.keys(stored.records).length, Object.keys(c.records).length);
});

/* ---------------- 場中の未確定バー ---------------- */

test("未確定バー: 取引時間中の当日バーだけを落とす (2026-11-13 の実測値で検査)", async () => {
  const { dropInProgressBar } = await import("../src/datasources/yahoo.ts");
  // SAP.DE: 11-13 08:00 UTC に寄り付き、16:30 UTC に引ける。11:58 UTC に取得した
  const sap = [{ t: 1794470400 }, { t: 1794556800 }];
  const sapRegular = { start: 1794556800, end: 1794587400 };
  const during = dropInProgressBar(sap, sapRegular, 1794571108);
  assert.equal(during.dropped, true);
  assert.equal(during.bars.length, 1, "場中の途中経過を日次バーとして残している");

  // 引けた後に取りに行けば、同じバーは確定値として残す
  const after = dropInProgressBar(sap, sapRegular, sapRegular.end + 60);
  assert.equal(after.dropped, false);
  assert.equal(after.bars.length, 2);

  // AAPL: 取得時点で今日の取引はまだ始まっていない。最後のバーは前日の確定値
  const aapl = [{ t: 1794407400 }, { t: 1794493800 }];
  const pre = dropInProgressBar(aapl, { start: 1794580200, end: 1794603600 }, 1794571108);
  assert.equal(pre.dropped, false, "前日の確定バーを落としている");

  // 取引時間帯が分からなければ何も落とさない (推測で最新バーを捨てない)
  assert.equal(dropInProgressBar(sap, undefined, 1794571108).dropped, false);
  assert.equal(dropInProgressBar(sap, { start: 1794556800 }, 1794571108).dropped, false);
  assert.equal(dropInProgressBar([], sapRegular, 1794571108).dropped, false);
});

/* ---------------- 指数・マクロの高頻度更新とニュースの間引き ---------------- */

test("更新周期: ニュースを回さない回は、余った予算で指数・マクロ・セクター代表を取り直す", async (t) => {
  installFetch();
  t.after(() => { globalThis.fetch = realFetch; });
  const { env } = makeEnv();
  const { NEWS_EVERY, hotList } = await import("../src/pipeline.ts");

  // 1 回目 (前回の結果が無いのでニュースを回す)
  const first = await runPipeline(env, { shard: 0 });
  assert.equal(first.meta.newsRefreshed, true);

  // 2 回目: ニュースを回さない回。前回の要約を引き継ぎ、その分の予算が指数側に回る
  externalFetches = 0;
  const shard = NEWS_EVERY + 1;
  const second = await runPipeline(env, { shard });
  assert.equal(second.meta.newsRefreshed, false);
  assert.equal(second.newsBrief!.asOf, first.newsBrief!.asOf, "回していないのに要約の時刻が新しくなっている");
  assert.ok((second.meta.hotRefreshed ?? 0) >= 8, `指数側の取り直しが ${second.meta.hotRefreshed} 本しか無い`);
  assert.ok(externalFetches <= DEFAULT_FETCH_BUDGET, `外部フェッチ ${externalFetches} 本が予算を超えた`);

  // 取り直した銘柄はシャードの外の「指数・マクロ・セクター代表」
  const inShard = new Set(shardUniverse(shard, DEFAULT_SHARDS).map((i) => i.symbol));
  const hot = new Set(hotList().map((i) => i.symbol));
  const extra = Object.values(second.records).filter(
    (r) => !inShard.has(r.instrument.symbol) && r.asOf === second.records[[...inShard][0]]?.asOf
  );
  assert.ok(extra.every((r) => hot.has(r.instrument.symbol)), "個別株を余分に取っている");
});

test("更新周期: カーソルは一巡し、今回のシャードにある銘柄は重ねて取らない", async () => {
  const { hotList, pickHot } = await import("../src/pipeline.ts");
  const hot = hotList();
  assert.ok(hot.length >= 80 && hot.length <= 130, `高頻度の対象が ${hot.length} 本`);
  assert.ok(hot.every((i) => ["benchmark", "macro", "sector-proxy"].includes(i.role)));
  assert.equal(hot[0].priority ?? 5, Math.min(...hot.map((i) => i.priority ?? 5)), "重要な指数から回していない");

  const seen = new Set<string>();
  let cursor = 0;
  for (let k = 0; k < 20; k++) {
    const r = pickHot(hot, cursor, 13, new Set());
    r.picked.forEach((i) => seen.add(i.symbol));
    cursor = r.next;
  }
  assert.equal(seen.size, hot.length, "一巡しても取られない銘柄がある");
  const skip = new Set([hot[0].symbol, hot[1].symbol]);
  assert.ok(!pickHot(hot, 0, 5, skip).picked.some((i) => skip.has(i.symbol)));
  assert.deepEqual(pickHot(hot, 0, 0, new Set()).picked, []);
});

test("時刻: asOf は価格を取得した時刻。再計算しても新しくならない", async () => {
  const { analyzeInstrument } = await import("../src/pipeline.ts");
  const inst = getInstrument("^GSPC")!;
  const bars = walk(300, 1).map((c, i) => ({ t: 1_700_000_000 + i * 86400, o: c, h: c, l: c, c, v: 1 }));
  const fetchedAt = "2026-11-12T21:30:00.000Z";
  const rec = analyzeInstrument(inst, { symbol: "^GSPC", name: "x", currency: "USD", bars, source: "yahoo", fetchedAt }, null);
  assert.equal(rec.asOf, fetchedAt, "分析した時刻が「データの時刻」として出ている");
  assert.equal(rec.dataQuality.fetchedAt, fetchedAt);
  assert.ok(Date.parse(rec.dataQuality.processedAt!) > Date.parse(fetchedAt));
});

test("品質: 市場に追いついていない銘柄と、怪しい値を見つける", async () => {
  const { analyzeInstrument, isStale, STALE_AFTER_DAYS } = await import("../src/pipeline.ts");
  const { computeQuality, findAnomalies } = await import("../src/quality.ts");
  const now = Date.parse("2026-11-14T06:46:00Z");
  const mk = (symbol: string, lastDay: string, fetchedAt: string, over: Record<string, unknown> = {}) => {
    const end = Date.parse(`${lastDay}T14:30:00Z`) / 1000;
    const bars = walk(300, 3).map((c, i) => ({ t: end - (299 - i) * 86400, o: c, h: c, l: c, c, v: 1 }));
    const inst = { symbol, name: symbol, nameJa: symbol, region: "US", sector: "broad", role: "benchmark", assetClass: "index", currency: "USD", ...over } as never;
    return analyzeInstrument(inst, { symbol, name: symbol, currency: "USD", bars, source: "yahoo", fetchedAt }, null);
  };
  // 2026-11-14 に実際に起きた形: 米国は 11-13 を引けているのに、S&P 500 は 11-12 の終値のまま
  const records = {
    "^GSPC": mk("^GSPC", "2026-11-12", "2026-11-13T05:00:00Z"),
    "^DJI": mk("^DJI", "2026-11-13", "2026-11-13T22:00:00Z"),
    OLD: mk("OLD", "2026-10-01", "2026-10-02T00:00:00Z"),
    BTC: mk("BTC-USD", "2026-11-14", "2026-11-14T06:00:00Z", { assetClass: "crypto", role: "macro" }),
  };
  const q = computeQuality(records, [] as never, now, isStale, STALE_AFTER_DAYS);
  const us = q.markets!.find((m) => m.region === "US")!;
  assert.equal(us.latestBar, "2026-11-13");
  assert.equal(us.behind, 2, "古い S&P 500 を「追いついていない」と数えていない");
  assert.equal(records["^GSPC"].dataQuality.behindMarket, true);
  assert.equal(records["^DJI"].dataQuality.behindMarket, false);
  // 暗号資産は週末も動くので、株式市場の取引日とは比べない
  assert.equal(records.BTC.dataQuality.behindMarket, undefined);
  assert.equal(q.stale, 1);
  // 止まった銘柄の日付は「市場の最新」の根拠にならない (全部古ければ判定しない)
  assert.ok(q.ageHours!.max > q.ageHours!.p50);

  const odd = mk("ODD", "2026-11-13", "2026-11-13T22:00:00Z");
  odd.price.r1d = -0.62;
  odd.fundamentals = { forwardPE: -3, dividendYield: 5.2 } as never;
  const kinds = findAnomalies([odd])!.map((a) => a.kind).join(" / ");
  assert.ok(kinds.includes("±40%") && kinds.includes("予想 PER") && kinds.includes("配当利回り"), kinds);
  // 見つけるだけで、値は直さない
  assert.equal(odd.price.r1d, -0.62);
});


test("品質: 古い銘柄はピア集団と再利用されたスコアカードから除外する", async () => {
  const { analyzeInstrument, applyCrossSection } = await import("../src/pipeline.ts");
  const now = Date.parse("2026-12-02T08:00:00Z");
  const make = (symbol: string, lastDay: string, pe: number | null): InstrumentRecord => {
    const end = Date.parse(lastDay + "T00:00:00Z") / 1000;
    const bars = walk(300, 3).map((c, i) => ({
      t: end - (299 - i) * 86400, o: c, h: c, l: c, c, v: 1,
    }));
    const inst: Instrument = { symbol, name: symbol, nameJa: symbol, region: "US",
      sector: "broad", role: "constituent", assetClass: "equity", currency: "USD" };
    const rec = analyzeInstrument(inst, { symbol, name: symbol, currency: "USD",
      bars, source: "yahoo", fetchedAt: "2026-12-02T07:00:00Z" }, null);
    rec.fundamentals = { forwardPE: pe, trailingPE: pe, priceToBook: pe === null ? null : pe / 10 } as Fundamentals;
    return rec;
  };
  // Object.fromEntries だけだと { [k: string]: … } に推論され、スプレッドで型が潰れる。明示する
  const fresh: Record<string, InstrumentRecord> = Object.fromEntries(Array.from({ length: 6 }, (_, i) => [
    "F" + i, make("F" + i, "2026-12-01", 10 + i),
  ]));
  applyCrossSection(fresh, undefined, { now });
  const baseline = Object.fromEntries(Object.entries(fresh).map(([k, r]) => [k, structuredClone(r.valuation)]));
  assert.ok(baseline.F0, "比較対象のスコアカードがない");

  // 前回の実行から持ち越したスコアカードを抱えた古い銘柄 (PE 190 = 混入すれば分布が大きく動く)
  const stale = make("OLD", "2026-10-01", 190);
  stale.valuation = fresh.F0.valuation;
  stale.quality = fresh.F0.quality;
  stale.growth = fresh.F0.growth;
  const records: Record<string, InstrumentRecord> = { ...fresh, OLD: stale };
  applyCrossSection(records, undefined, { now });

  // 1. 古いスコアカードが残らない (0 ではなく null = 欠損)
  for (const k of ["valuation", "quality", "growth", "factors"] as const) {
    assert.equal(stale[k], null, `${k} が残っている`);
    assert.notEqual(stale[k] as unknown, 0);
  }
  // 2. 母集団に混入しない → 3. 正常銘柄の評価は 1 件も変わらない
  for (const k of Object.keys(fresh)) {
    assert.deepEqual(records[k].valuation, baseline[k], `${k} の評価が古い銘柄に汚染された`);
  }
  assert.ok(stale.dataQuality.warnings.some((w) => w.includes("順位から除外")));

  // 4. 正常な価格を取り直したら評価に復帰し、こんどは母集団に入る (= 上の不変が偶然ではない)
  const recovered = make("OLD", "2026-12-01", 190);
  records.OLD = recovered;
  applyCrossSection(records, undefined, { now });
  assert.ok(recovered.valuation, "新しいバーを取得した銘柄が評価に復帰しない");
  assert.ok(!recovered.dataQuality.warnings.some((w) => w.includes("順位から除外")), "除外の警告が残っている");
  assert.notDeepEqual(records.F0.valuation, baseline.F0, "復帰した銘柄が母集団に入っていない");

  // 5. 欠損とゼロを混同しない: PER が取れない新しい銘柄は 0 倍扱いで最割安にならない
  const missing = make("NOPE", "2026-12-01", null);
  records.NOPE = missing;
  applyCrossSection(records, undefined, { now });
  const pe = missing.valuation?.metrics.find((m) => m.key === "trailingPE");
  assert.ok(!pe || pe.value === null, "欠損の PER に値が入った");
});

test("品質: 「被覆 100%」と項目別の被覆を分け、異常値は総数と種類別件数を必ず出す", async () => {
  const { analyzeInstrument, isStale, STALE_AFTER_DAYS } = await import("../src/pipeline.ts");
  const { computeQuality, ANOMALY_SAMPLE } = await import("../src/quality.ts");
  const now = Date.parse("2026-12-02T08:00:00Z");
  const end = Date.parse("2026-12-01T14:30:00Z") / 1000;
  const bars = walk(300, 3).map((c, i) => ({ t: end - (299 - i) * 86400, o: c, h: c, l: c, c, v: 1 }));
  const records: Record<string, InstrumentRecord> = {};
  for (let i = 0; i < ANOMALY_SAMPLE + 10; i++) {
    const symbol = `E${i}`;
    const inst: Instrument = { symbol, name: symbol, nameJa: symbol, region: "US", sector: "broad",
      role: "constituent", assetClass: "equity", currency: "USD" };
    const r = analyzeInstrument(inst, { symbol, name: symbol, currency: "USD", bars, source: "yahoo", fetchedAt: "2026-12-02T07:00:00Z" }, null);
    // 全銘柄にファンダのオブジェクトはあるが、FCF は半分にしか無い。PBR は全銘柄が定義域外
    r.fundamentals = { priceToBook: 142, freeCashflowValue: i % 2 === 0 ? 1e9 : null } as Fundamentals;
    records[symbol] = r;
  }
  const q = computeQuality(records, [] as never, now, isStale, STALE_AFTER_DAYS);
  assert.equal(q.fundamentalsCoverage, 1);
  assert.equal(q.fundamentalsFieldCoverage!.freeCashflowValue, 0.5);
  assert.equal(q.fundamentalsFieldCoverage!.marketCap, 0, "欠損を 0 件として数える (100% にしない)");
  assert.equal(q.anomalies!.length, ANOMALY_SAMPLE);
  assert.equal(q.anomalyTotal, ANOMALY_SAMPLE + 10, "標本数を総数として報告している");
  assert.equal(Object.values(q.anomalyByKind!).reduce((a, b) => a + b, 0), q.anomalyTotal);
});

test("パイプライン: レコードの保存が失敗したら、meta にその失敗と recordsSaved=false を残す (黙殺しない)", async (t) => {
  installFetch();
  t.after(() => { globalThis.fetch = realFetch; });
  const { env, storage } = makeEnv();
  const { loadMeta } = await import("../src/storage.ts");
  const put = storage.put.bind(storage);
  storage.put = async (k: string | Record<string, unknown>, v?: unknown) => {
    const keys = typeof k === "string" ? [k] : Object.keys(k);
    if (keys.some((x) => x.startsWith("records:v2"))) throw new Error("simulated DO write failure");
    return put(k, v);
  };
  await runPipeline(env, { shard: shardOf("^GSPC") });
  const meta = await loadMeta(env);
  assert.ok(meta, "meta 自体は保存される (正常な部分は維持する)");
  assert.equal(meta.meta.recordsSaved, false);
  assert.ok(meta.meta.errors.some((e) => e.startsWith("save-records:")), meta.meta.errors.join(" | "));
  assert.equal(meta.meta.errorByKind!["save-records"], 1);
  // 件数は標本 (30 件) ではなく総数。種類別の合計と一致する
  assert.equal(Object.values(meta.meta.errorByKind!).reduce((a, b) => a + b, 0), meta.meta.errorTotal);
  // 段階ごとの時間を記録し、合計は全体の経過時間を超えない
  const phases = meta.meta.phaseMs!;
  for (const k of ["prices", "fundamentals", "analysis", "save-records"]) assert.ok(k in phases, k);
  assert.ok(Object.values(phases).reduce((a, b) => a + b, 0) <= meta.meta.elapsedMs);
});

test("パイプライン: 保存が成功した回は recordsSaved=true", async (t) => {
  installFetch();
  t.after(() => { globalThis.fetch = realFetch; });
  const { env } = makeEnv();
  const { loadMeta } = await import("../src/storage.ts");
  await runPipeline(env, { shard: shardOf("^GSPC") });
  const meta = await loadMeta(env);
  assert.equal(meta!.meta.recordsSaved, true);
  assert.equal(meta!.meta.errorByKind!["save-records"], undefined);
});

test("パイプライン: 予算切れの件数は標本 (40 件) で切らず、総数と種類別を meta に残す (ZERO-008)", async (t) => {
  installFetch();
  t.after(() => { globalThis.fetch = realFetch; });
  const { env } = makeEnv();
  // 予算 2 本: シャード 1 つ分 (13〜16 銘柄) の価格すら取り切れない
  (env as unknown as Record<string, string>).FETCH_BUDGET = "2";
  const { loadMeta } = await import("../src/storage.ts");
  await runPipeline(env, { shard: shardOf("^GSPC") });
  const m = (await loadMeta(env))!.meta;
  assert.ok((m.budgetSkippedTotal ?? 0) > 0, "予算切れが起きていない (テストの前提)");
  assert.equal(m.errorByKind!["budget-skip"], m.budgetSkippedTotal);
  assert.equal(Object.values(m.budgetSkippedByKind!).reduce((a, b) => a + b, 0), m.budgetSkippedTotal);
  assert.ok(m.budgetSkippedByKind!.chart > 0, "価格の取りこぼしが種類別に数えられていない");
  assert.equal(Object.values(m.errorByKind!).reduce((a, b) => a + b, 0), m.errorTotal);
});

test("ZERO-011: 別のシャードの回でも、引き継いだ英国株のファンダが移行される (振る舞いで確認)", async (t) => {
  installFetch();
  t.after(() => { globalThis.fetch = realFetch; });
  const { env } = makeEnv();
  const { loadRecords, saveRecords } = await import("../src/storage.ts");
  const ukShard = shardOf("GSK.L");
  await runPipeline(env, { shard: ukShard });
  const recs = await loadRecords(env);
  const gsk = recs["GSK.L"];
  assert.ok(gsk, "テストの前提: GSK.L のレコードがある");
  const px = gsk.price.last; // 補助単位 (ペンス) の株価として扱う
  const shares = 4.0e9;
  const bvps = px / 100 / 4; // 本来の PBR は 4 倍
  // #97 より前の保存形式: Yahoo の PBR はペンス ÷ ポンドで 100 倍 (400 倍)、目印なし
  gsk.fundamentals = {
    ...(Object.fromEntries(Object.keys(gsk.fundamentals ?? {}).map((k) => [k, null]))),
    symbol: "GSK.L", asOf: "2026-11-30T00:00:00Z", source: "yahoo:quoteSummary",
    currency: "GBP", priceCurrency: "GBp", marketCap: shares * (px / 100), sharesOutstanding: shares,
    bookValuePerShare: bvps, priceToBook: px / bvps, fieldSources: { priceToBook: "yahoo:defaultKeyStatistics" },
  } as unknown as Fundamentals;
  await saveRecords(env, recs);

  const other = Array.from({ length: DEFAULT_SHARDS }, (_, s) => s).find((s) => s !== ukShard)!;
  await runPipeline(env, { shard: other });
  const after = (await loadRecords(env))["GSK.L"].fundamentals!;
  assert.ok(Math.abs(after.priceToBook! - 4) < 1e-9, `PBR が移行されていない: ${after.priceToBook}`);
  assert.equal(after.unitNormalization, "minor-unit/v1");
});

test("パイプライン: 前回のレコードを読めなければ、何も上書きせずに中断し、中断の記録を残す", async (t) => {
  installFetch();
  t.after(() => { globalThis.fetch = realFetch; });
  const { env, storage } = makeEnv();
  const { loadRecords, kvGet } = await import("../src/storage.ts");
  const { LAST_FAILURE_KEY } = await import("../src/pipeline.ts");
  await runPipeline(env, { shard: shardOf("^GSPC") });
  const before = JSON.stringify(await loadRecords(env));
  const n = Object.keys(JSON.parse(before)).length;
  assert.ok(n > 0, "テストの前提: 保存済みのレコードがある");

  const get = storage.get.bind(storage);
  let failReads = true;
  storage.get = async (k: string | string[]) => {
    const keys = Array.isArray(k) ? k : [k];
    if (failReads && keys.some((x) => x.startsWith("records:v2"))) throw new Error("simulated DO read failure");
    return get(k as never);
  };
  await assert.rejects(runPipeline(env, { shard: shardOf("XLK") }), /load-records failed; nothing overwritten/);
  failReads = false;
  assert.equal(JSON.stringify(await loadRecords(env)), before, "保存済みのレコードが上書きされた");
  const failure = await kvGet<{ stage: string; error: string }>(env, LAST_FAILURE_KEY);
  assert.equal(failure?.stage, "load-records");
  assert.match(failure!.error, /simulated DO read failure/);
});

test("パイプライン: 見通しの保存が失敗しても meta に outlookSaved=false と失敗を残す", async (t) => {
  installFetch();
  t.after(() => { globalThis.fetch = realFetch; });
  const { env, storage } = makeEnv();
  const { loadMeta } = await import("../src/storage.ts");
  const put = storage.put.bind(storage);
  storage.put = async (k: string | Record<string, unknown>, v?: unknown) => {
    const keys = typeof k === "string" ? [k] : Object.keys(k);
    if (keys.some((x) => x.startsWith("outlook"))) throw new Error("simulated outlook write failure");
    return put(k, v);
  };
  await runPipeline(env, { shard: shardOf("^GSPC") });
  const m = (await loadMeta(env))!.meta;
  assert.equal(m.outlookSaved, false);
  assert.equal(m.recordsSaved, true);
  assert.equal(m.errorByKind!["save-outlook"], 1);
});

test("品質: 決算通貨の被覆は、取引通貨で代用した値を数えず、代用の割合を別に出す (ZERO-023)", async () => {
  const { analyzeInstrument, isStale, STALE_AFTER_DAYS } = await import("../src/pipeline.ts");
  const { computeQuality } = await import("../src/quality.ts");
  const now = Date.parse("2026-12-02T08:00:00Z");
  const end = Date.parse("2026-12-01T14:30:00Z") / 1000;
  const bars = walk(300, 3).map((c, i) => ({ t: end - (299 - i) * 86400, o: c, h: c, l: c, c, v: 1 }));
  const records: Record<string, InstrumentRecord> = {};
  const srcs = ["yahoo:financialData.financialCurrency", "fallback:price.currency (決算通貨が取れず取引通貨で代用)", undefined, "yahoo:financialData.financialCurrency"];
  srcs.forEach((src, i) => {
    const symbol = `C${i}`;
    const inst: Instrument = { symbol, name: symbol, nameJa: symbol, region: "US", sector: "broad", role: "constituent", assetClass: "equity", currency: "USD" };
    const r = analyzeInstrument(inst, { symbol, name: symbol, currency: "USD", bars, source: "yahoo", fetchedAt: "2026-12-02T07:00:00Z" }, null);
    r.fundamentals = { currency: "USD", fieldSources: src ? { currency: src } : {} } as unknown as Fundamentals;
    records[symbol] = r;
  });
  const q = computeQuality(records, [] as never, now, isStale, STALE_AFTER_DAYS);
  assert.equal(q.fundamentalsFieldCoverage!.currency, 0.5, "代用・出所不明を決算通貨として数えた");
  assert.equal(q.fundamentalsFieldCoverage!.currencyFallback, 0.25);
});

test("パイプライン: 分割片が欠けた (壊れた) ストアは、空と黙って見なさず、記録を残して作り直す。更新は止まらない (ZERO-024)", async (t) => {
  installFetch();
  t.after(() => { globalThis.fetch = realFetch; });
  const { env, storage } = makeEnv();
  const { loadMeta, loadRecords, kvGet } = await import("../src/storage.ts");
  const { LAST_FAILURE_KEY } = await import("../src/pipeline.ts");
  await runPipeline(env, { shard: shardOf("^GSPC") });
  const parts = [...storage.data.keys()].filter((k) => k.startsWith("records:v2") && k !== "records:v2");
  assert.ok(parts.length > 0, "テストの前提: 分割片がある");
  storage.data.delete(parts[0]);
  // 壊れたまま中断し続けると更新が永久に止まる (再検証の 3 回目の指摘) ので、作り直して進む
  await runPipeline(env, { shard: shardOf("XLK") });
  const m = (await loadMeta(env))!.meta;
  assert.equal(m.recordsRebuiltFromCorruption, true);
  assert.ok(m.errors.some((e) => e.startsWith("records-corrupt:")), m.errors.join(" | "));
  assert.equal((await kvGet<{ stage: string }>(env, LAST_FAILURE_KEY))?.stage, "records-corrupt-rebuilt");
  assert.ok(Object.keys(await loadRecords(env)).length > 0, "作り直したレコードが保存されていない");
  // 次の回は通常どおり (壊れた状態から回復している)
  await runPipeline(env, { shard: shardOf("^GSPC") });
  assert.equal((await loadMeta(env))!.meta.recordsRebuiltFromCorruption, undefined);
});

test("パイプライン: 価格系列の保存失敗を黙殺せず、種類別に数える", async (t) => {
  installFetch();
  t.after(() => { globalThis.fetch = realFetch; });
  const { env, storage } = makeEnv();
  const { loadMeta } = await import("../src/storage.ts");
  const put = storage.put.bind(storage);
  storage.put = async (k: string | Record<string, unknown>, v?: unknown) => {
    const keys = typeof k === "string" ? [k] : Object.keys(k);
    if (keys.some((x) => x.startsWith("bars:"))) throw new Error("simulated series write failure");
    return put(k, v);
  };
  await runPipeline(env, { shard: shardOf("^GSPC") });
  const m = (await loadMeta(env))!.meta;
  assert.ok((m.errorByKind!["save-series"] ?? 0) > 0, JSON.stringify(m.errorByKind));
});

test("API: レコードを読めなくても品質ページは 500 にせず、理由と中断の記録を返す (再検証の指摘)", async (t) => {
  installFetch();
  // 許諾後の振る舞いを検査する (本番の台帳では /api/quality は 451。test/compliance.test.ts)
  const { useRegistryForTesting } = await import("../src/compliance/rights.ts");
  const { clearedRegistry } = await import("./helpers.ts");
  useRegistryForTesting(clearedRegistry());
  t.after(() => { globalThis.fetch = realFetch; useRegistryForTesting(null); });
  const { env, storage } = makeEnv();
  await runPipeline(env, { shard: shardOf("^GSPC") });
  const parts = [...storage.data.keys()].filter((k) => k.startsWith("records:v2") && k !== "records:v2");
  storage.data.delete(parts[0]);
  const worker = (await import("../src/index.ts")).default;
  const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;
  const res = await worker.fetch(new Request("https://qaiz.test/api/quality"), env, ctx);
  assert.equal(res.status, 200, "壊れたストアで品質ページが 500 になった");
  assert.match(res.headers.get("X-QAIZ-Records-Error") ?? "", /CorruptValueError/);
  assert.equal(res.headers.get("Cache-Control"), "no-store", "読めなかった応答をキャッシュさせない");
  const body = await res.json() as { recordsError: string | null };
  assert.match(body.recordsError ?? "", /分割片/);
  // 既存の銘柄を「存在しない (404)」と答えない
  const sym = await worker.fetch(new Request("https://qaiz.test/api/symbol/%5EGSPC"), env, ctx);
  assert.equal(sym.status, 503);
  assert.match(((await sym.json()) as { recordsError: string }).recordsError, /分割片/);
  const health = await worker.fetch(new Request("https://qaiz.test/api/health"), env, ctx);
  assert.equal(health.headers.get("X-QAIZ-Records-Error"), null, "レコードを読まない応答に印を付けた");
});
