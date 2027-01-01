import { sealedPage } from "./sealed.ts";
import { discovery } from "./discovery.ts";
import { fetchObservationFeed } from "./public/observation-feed.ts";
import { publicSources } from "./public/source-directory.ts";
import { fetchEcbHistory, fetchEcbReference } from "./market/ecb-reference.ts";
import {
  GICS_SECTORS,
  INDUSTRY_GROUPS,
  REGION_META,
  SECTOR_META,
  SECTOR_ORDER,
  UNIVERSE,
  VERSION,
  getInstrument,
} from "./config/index.ts";
import { LAST_FAILURE_KEY, runPipeline } from "./pipeline.ts";
import {
  AnalyticsStore,
  loadMeta,
  loadOutlook,
  loadRecords,
  loadSeries,
} from "./storage.ts";
import {
  PIT_EXPORT_DEFAULT_DAYS,
  PIT_EXPORT_MAX_DAYS,
  loadPitPage,
  pitStatus,
  toNdjson,
} from "./pit.ts";
import { PRESETS, SUMMARY_FIELDS, runScreener } from "./analytics/screener.ts";
import { DCF_ASSUMPTIONS, analyzeExpectations } from "./analytics/expectations.ts";
import { currencyMismatch } from "./analytics/fundamentals.ts";
import { buildAlmanac } from "./almanac/index.ts";
import { buildCalendar } from "./calendar.ts";
import { fetchSocial } from "./datasources/social.ts";
import { BUILD } from "./build-info.ts";
import { buildProvenance, commitLabel, COMMIT_HEADER, SERVED_BY_HEADER } from "./provenance.ts";
import { PHYSICAL_CRON } from "./crons.ts";
import { findAnomalies } from "./quality.ts";
import type { Filter, Operator, ScreenerQuery } from "./analytics/screener.ts";
import type { Env, InstrumentRecord, RegionId, SectorId } from "./types.ts";
import { buildFeed, regimeItem, withItemsSha256 } from "./feed.ts";
import { buildAtlas } from "./atlas.ts";
import { buildUnifiedObservation, fetchWorldFeed } from "./integration.ts";
import { buildFrontierPayload, fetchFrontier } from "./frontier.ts";
import { loadLedger, loadScorecardSummary } from "./forecast.ts";
import { acquireRunSlot, authorizeRefresh } from "./guard.ts";
import { loadFluctuations } from "./physical/fluctuations.ts";
import { PHYSICAL_GROUPS, loadBoard, runPhysical } from "./physical/pipeline.ts";
import type { PhysicalGroup } from "./physical/pipeline.ts";
import { PHYSICAL_SOURCES, sourcesSummary } from "./physical/registry.ts";
import { SERIES_PREFIX, loadIndex, loadSeriesMany, physicalExportPage } from "./physical/store.ts";
import type { StoredSeries } from "./physical/store.ts";
import { kvGet } from "./storage.ts";

import { capture as captureWorldField, current as currentWorldField, history as worldFieldHistory } from "./worldfield/archive.ts";
import { captureFX, fxDesk, parseFXQuery } from "./fx/desk.ts";
import { RateLimiter, handleMcp } from "./mcp.ts";
import { identify, spend, unauthorized } from "./mcp-access.ts";
import { drawPass, handlePass } from "./pay/pass.ts";
import { FAST_PREFIX, FAST_TTL, NotFound, loadFact, parseItem } from "./fast/facts.ts";
import { ECONOMY_PREFIX, NoData, PARTS, captureEconomy, fillEconomy, loadCompany, readPart } from "./fast/economy.ts";
import type { PartId } from "./fast/economy.ts";
import type { Kind } from "./fast/facts.ts";
import { buildQuestionDocument } from "./one-question/index.ts";
import { aiAllowed, blockedResponse, collectorAllowed, compliancePayload, decide } from "./compliance/rights.ts";
import { installEgressGuard } from "./compliance/egress.ts";

export { AnalyticsStore };

/** 物理データ収集の cron 式。wrangler.toml の [triggers] と一字一句同じにすること */
// PHYSICAL_CRON は src/crons.ts へ移した (エントリモジュールは handler とクラス以外を export しない)

/**
 * QAIZ — Quantitative Analyst Intelligence Zone
 *
 * 地域 × セクターの株式を、バリュエーション (PER/PBR/EV-EBITDA)、
 * クオリティ (ROE/利益率/財務)、成長、テクニカル、リスク、アナリスト
 * コンセンサスの全レイヤーで横断的に見るためのエッジ API + ダッシュボード。
 *
 * ルーティング:
 *   GET  /api/health                ヘルスチェック
 *   GET  /api/overview              ダッシュボード初期表示に必要な一式
 *   GET  /api/universe              ユニバース定義 (地域/セクター/GICS 風産業グループ/銘柄)
 *   GET  /api/sectors?region=US     地域×セクター集計
 *   GET  /api/screener?...          スクリーニング (GET 簡易版。industry=semis,banks で産業グループ絞り込み)
 *   POST /api/screener              スクリーニング (JSON クエリ全機能)
 *   GET  /api/presets               プリセット条件一覧
 *   GET  /api/symbol/{symbol}       個別銘柄の全分析
 *   GET  /api/compare?symbols=a,b   複数銘柄の横並び
 *   GET  /api/history/{symbol}      日次バー (チャート描画用)
 *   GET  /api/rotation?region=US    セクターローテーション座標
 *   GET  /api/breadth               市場の幅
 *   GET  /api/regime                相場レジーム判定
 *   GET  /api/feed                  ネットワーク向けの出口 (gentaron.feed/1)
 *   GET  /api/correlation           相関行列・主成分・クラスタ
 *   GET  /api/factors?group=equity  ファクターランキング (個別株 / fund で土俵を分ける)
 *   GET  /api/atlas                 全銘柄の地形を 1 往復で配る束 (保有を問い合わせに載せない連携用)
 *   GET  /api/fx                    通貨強弱・通貨ペア履歴・FX要因分解・ニュース観測記録
 *   GET  /api/unified               市場×世界潮流×物理観測×研究フロンティアの読み取り専用統合束 (予測に非接続)
 *   GET  /api/frontier              MPL・Orbital Eternity のレーダー digest を検証して返す (予測に非接続)
 *   GET  /api/forecasts             予測履歴の採点 (書き換えない台帳からの集計)
 *   GET  /api/forecasts/{symbol}    セクター代表 1 本の予測履歴
 *   GET  /api/outlook?region=US     セクター先行き見通しランキング
 *   GET  /api/news                  収集済みニュース + AI 概況要約
 *   GET  /api/pit/status            Point-in-Time ジャーナルの蓄積状況
 *   GET  /api/pit/export?from=&to=&days=  PIT ジャーナルの NDJSON エクスポート (ページ送り。研究ラボ用)
 *   GET  /api/quality               データ品質 (鮮度の実測・市場への追随・怪しい値・AI の成否)
 *   GET  /api/physical              現実世界の観測ボード (海運・日射・災害。仮説・未検証)
 *   GET  /api/physical/sources      データ源の台帳 (接続済み・未接続とその理由)
 *   GET  /api/physical/status       収集の状況 (グループごとの直近の成否)
 *   GET  /api/physical/series/{id}  1 系列の観測履歴 (初めて見た時刻・訂正つき)
 *   GET  /api/physical/export?after=&limit=  系列ID順のページング式ジャーナル退避
 *   POST /api/physical/refresh?group=  物理データの手動収集 (Bearer REFRESH_TOKEN 必須)
 *   POST /api/refresh?shard=n&full=1  パイプライン手動実行 (Bearer REFRESH_TOKEN 必須)
 *   GET  /.well-known/ai-catalog.json, /api/mcp/server-card   AI のほうから見つけるための案内
 *   POST /api/mcp                   MCP (Claude / ChatGPT のコネクタ)。読み取り専用で上の GET を内部で呼ぶ
 *   GET  /api/compliance            権利台帳と、公開面・収集ごとの現在の判定
 *   GET  /*                         静的ページ (自前の内容だけ)
 *
 * コンプライアンス (src/compliance/, COMPLIANCE.md):
 *   上の /api/* のうち、権利台帳 (configs/data_rights.json) で許諾を確認した出所だけで
 *   できているものしか応答しない。それ以外は 451。外向きの fetch も台帳で止める。
 *   投資判断に近い表示と AI 生成文は、データの許諾とは別の確認が済むまで出さない。
 */

/**
 * 決算通貨と取引通貨が違う銘柄の一覧。該当銘柄の FCF 利回り・EV/FCF・EV/売上・ROIC は計算しない。
 * 修正前に保存されたレコード (priceCurrency が無い) は instrument.currency で判定し、
 * まだ旧計算の値を持っているもの (stale) を別に数える。全シャードが一巡すれば 0 になる。
 */
function currencyReport(list: InstrumentRecord[]) {
  const rows = list
    .filter((r) => r.fundamentals && currencyMismatch(r.fundamentals, r.instrument.currency))
    .map((r) => ({
      symbol: r.instrument.symbol,
      nameJa: r.instrument.nameJa,
      region: r.instrument.region,
      reporting: r.fundamentals!.currency,
      trading: r.fundamentals!.priceCurrency ?? r.instrument.currency,
      staleDerived: isFinite(r.fundamentals!.fcfYield as number) && r.fundamentals!.fcfYield !== null,
    }));
  return {
    note: "決算通貨と取引通貨が違う銘柄。FCF 利回り・EV/FCF・EV/売上・ROIC は単位がずれるので計算しない。staleDerived は修正前の計算値がまだ残っているレコード (次のシャード更新で消える)",
    withFundamentals: list.filter((r) => r.fundamentals).length,
    mismatched: rows.length,
    staleDerived: rows.filter((r) => r.staleDerived).length,
    rows,
  };
}

/** Cache API で応答をエッジに置く。同じ URL への 2 回目以降は計算も外部取得もしない */
async function cached(request: Request, ctx: ExecutionContext, ttl: number, make: () => Response | Promise<Response>): Promise<Response> {
  if (request.method !== "GET" || typeof caches === "undefined") return make();
  const cache = (caches as unknown as { default: Cache }).default;
  // 鍵にコミットを入れる。入れないと、デプロイ直後も古いコードが作った JSON が TTL まで返り続け、
  // 新旧のスキーマが画面で混ざる (ZERO-005)
  const keyUrl = new URL(request.url);
  keyUrl.searchParams.set("__build", commitLabel(BUILD));
  const key = new Request(keyUrl.toString(), { method: "GET" });
  const hit = await cache.match(key);
  if (hit) return hit;
  const res = await make();
  if (res.status === 200) {
    const copy = new Response(res.clone().body, res);
    copy.headers.set("Cache-Control", `public, max-age=${ttl}`);
    ctx.waitUntil(cache.put(key, copy));
  }
  return res;
}

function json(data: unknown, status = 200, maxAge = 120): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": status === 200 ? `public, max-age=${maxAge}` : "no-store",
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Headers": "Content-Type, Authorization",
      "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
      // このレスポンスを作ったコード。エッジキャッシュから返っても書き換わらない
      [COMMIT_HEADER]: commitLabel(BUILD),
    },
  });
}

function csvList(v: string | null): string[] | undefined {
  if (!v) return undefined;
  const items = v.split(",").map((s) => s.trim()).filter(Boolean);
  return items.length > 0 ? items : undefined;
}

/**
 * GET のクエリ文字列からスクリーナークエリを組む簡易文法。
 *   ?f=fundamentals.forwardPE:lte:15&f=risk.beta:lte:1.2&sort=factors.composite:desc
 * URL だけで条件を共有できるようにするため、POST と同じ表現力を
 * なるべく持たせてある。
 */
function parseGetQuery(url: URL): ScreenerQuery {
  const filters: Filter[] = url.searchParams.getAll("f").map((raw) => {
    const [field, op, value, value2] = raw.split(":");
    const numeric = value !== undefined && value !== "" && Number.isFinite(Number(value));
    return {
      field,
      op: (op ?? "gte") as Operator,
      value: numeric ? Number(value) : value === "true" ? true : value === "false" ? false : value,
      value2: value2 === undefined ? undefined : Number(value2),
    };
  });
  const sort = url.searchParams.getAll("sort").map((raw) => {
    const [field, dir] = raw.split(":");
    return { field, dir: (dir === "asc" ? "asc" : "desc") as "asc" | "desc" };
  });
  return {
    regions: csvList(url.searchParams.get("region")) as RegionId[] | undefined,
    sectors: csvList(url.searchParams.get("sector")) as SectorId[] | undefined,
    industries: csvList(url.searchParams.get("industry")),
    roles: csvList(url.searchParams.get("role")),
    symbols: csvList(url.searchParams.get("symbols")),
    filters: filters.length > 0 ? filters : undefined,
    sort: sort.length > 0 ? sort : undefined,
    fields: csvList(url.searchParams.get("fields")),
    limit: Number(url.searchParams.get("limit")) || undefined,
    offset: Number(url.searchParams.get("offset")) || undefined,
  };
}

function universePayload() {
  const regions = Object.entries(REGION_META).map(([id, m]) => ({
    id,
    ...m,
    count: UNIVERSE.filter((i) => i.region === id).length,
  }));
  const sectors = SECTOR_ORDER.map((id) => ({
    id,
    ...SECTOR_META[id],
    count: UNIVERSE.filter((i) => i.sector === id).length,
  }));
  return {
    version: VERSION,
    size: UNIVERSE.length,
    regions: regions.filter((r) => r.count > 0),
    sectors: sectors.filter((s) => s.count > 0),
    classification: {
      note: "GICS 風の分類。QAIZ が手で付けたもので、公式 GICS データではない。",
      gicsSectors: GICS_SECTORS,
      industryGroups: INDUSTRY_GROUPS,
    },
    instruments: UNIVERSE.map((i) => ({
      symbol: i.symbol,
      name: i.name,
      nameJa: i.nameJa,
      region: i.region,
      sector: i.sector,
      role: i.role,
      assetClass: i.assetClass,
      currency: i.currency,
      industry: i.industry ?? null,
      theme: i.theme ?? null,
    })),
  };
}

async function handleApi(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  url: URL
): Promise<Response> {
  const path = url.pathname;

  if (path.startsWith(ECONOMY_PREFIX)) {
    if (request.method !== "GET") return json({ error: "GET only" }, 405);
    const part = path.slice(ECONOMY_PREFIX.length) as PartId;
    if (!PARTS.includes(part)) return json({ error: "not found" }, 404);
    // 取り置きを読むだけ。ここから発行元へは取りに行かない (公開の URL で外への取得を増やさせない)
    return cached(new Request(url.origin + path), ctx, 600, async () => {
      const got = await readPart(env, part);
      return got ? json(got, 200, 600) : json({ error: "not collected yet" }, 503);
    });
  }

  if (path.startsWith(`${FAST_PREFIX}stock/`)) {
    if (request.method !== "GET") return json({ error: "GET only" }, 405);
    const ticker = path.slice(`${FAST_PREFIX}stock/`.length);
    return cached(new Request(url.origin + path), ctx, 21_600, async () => {
      try { return json(await loadCompany(ticker), 200, 21_600); }
      catch (e) { return e instanceof NoData ? json({ error: "not found" }, 404) : json({ error: "source unavailable" }, 502); }
    });
  }

  if (path.startsWith(FAST_PREFIX)) {
    if (request.method !== "GET") return json({ error: "GET only" }, 405);
    let kind: Kind, name: string, version: string | null = null;
    try {
      const [head, ...rest] = path.slice(FAST_PREFIX.length).split("/");
      kind = head as Kind;
      if (kind === "osv") {
        const item = parseItem(`${rest[0]}:${decodeURIComponent(rest[1] ?? "")}@${url.searchParams.get("version") ?? ""}`);
        if (item.kind === "eol") throw new Error("osv は npm か pypi");
        [name, version] = [`${item.kind}/${item.name}`, item.version];
      } else {
        const item = parseItem(`${kind}:${decodeURIComponent(rest.join("/"))}`);
        if (item.version) throw new Error("版は付けない");
        name = item.name;
      }
    } catch (e) { return json({ error: (e as Error).message }, 400); }
    // 鍵は読み取った値だけから作る。余計なクエリを付けても、外部への取得は増えない
    const key = new Request(`${url.origin}${FAST_PREFIX}${kind}/${encodeURIComponent(name)}${version ? `?version=${encodeURIComponent(version)}` : ""}`);
    return cached(key, ctx, FAST_TTL[kind], async () => {
      try { return json(await loadFact(kind, name, version), 200, FAST_TTL[kind]); }
      catch (e) { return e instanceof NotFound ? json({ error: "not found" }, 404) : json({ error: "source unavailable" }, 502); }
    });
  }

  if (path === "/api/observations") {
    if (request.method !== "GET") return json({ error: "GET only" }, 405);
    return cached(new Request(url.origin + path), ctx, 300, async () => {
      try { return json(await fetchObservationFeed(), 200, 300); }
      catch { return json({ error: "observation feed unavailable" }, 503); }
    });
  }

  if (path === "/api/sources") {
    if (request.method !== "GET") return json({ error: "GET only" }, 405);
    try {
      const result = json(publicSources(url.searchParams), 200, 0);
      result.headers.set("Cache-Control", "no-store");
      return result;
    } catch (err) {
      if (err instanceof RangeError) return json({ error: err.message }, 400);
      throw err;
    }
  }

  if (path === "/api/reference-rates") {
    if (request.method !== "GET") return json({ error: "method not allowed" }, 405);
    return cached(new Request(url.origin + path), ctx, 900, async () => {
      try { return json(await fetchEcbReference(), 200, 900); }
      catch { return json({ error: "reference rates unavailable" }, 502); }
    });
  }

  if (path === "/api/reference-rates/history") {
    if (request.method !== "GET") return json({ error: "method not allowed" }, 405);
    return cached(new Request(url.origin + path), ctx, 900, async () => {
      try { return json(await fetchEcbHistory(), 200, 900); }
      catch { return json({ error: "reference history unavailable" }, 502); }
    });
  }

  if (path === "/api/fx" && request.method === "GET") {
    const now = Date.now();
    let query: ReturnType<typeof parseFXQuery>;
    try { query = parseFXQuery(url, now); }
    catch (error) {
      if (error instanceof RangeError) return json({ error: error.message }, 400);
      throw error;
    }
    const key = new URL(path, url.origin);
    key.search = new URLSearchParams({
      base: query.base, quote: query.quote, date: query.asOf, horizon: String(query.horizon),
    }).toString();
    return cached(new Request(key), ctx, 180, async () => json(await fxDesk(env, query, now), 200, 180));
  }

  if (path === "/api/worldfield" && request.method === "GET") {
    return cached(new Request(url.origin + path), ctx, 300, async () => json(await currentWorldField(env), 200, 300));
  }
  if (path === "/api/worldfield/history" && request.method === "GET") {
    const now = Date.now();
    const end = url.searchParams.get("end") ?? new Date(now).toISOString().slice(0,10);
    const days = Number(url.searchParams.get("days") ?? 30);
    try { return json(await worldFieldHistory(env,end,days,now),200,300); }
    catch(e) { if(e instanceof RangeError) return json({error:"invalid end date"},400); throw e; }
  }
  if (path === "/api/unified") {
    // Market and physical boards stay independent. No news/physical data is
    // back-fed into sector scores or forecasts. Partial outages return 200
    // with per-source statuses rather than silently fabricating values.
    // クエリ文字列を付けてキャッシュを素通りし、上流へ連打させない (キーはパスだけ)
    return cached(new Request(url.origin + path), ctx, 180, async () => {
      const [meta, board, world, frontier] = await Promise.all([
        loadMeta(env).catch(() => null),
        loadBoard(env).catch(() => null),
        fetchWorldFeed(env.UNDERCURRENT_INTELLIGENCE_URL),
        fetchFrontier(),
      ]);
      return json(buildUnifiedObservation(meta, board, world, Date.now(), frontier), 200, 180);
    });
  }
  if (path === "/api/frontier") {
    // 接続先は src/frontier.ts の台帳に固定。クエリ文字列は読まず、キャッシュキーもパスだけ
    return cached(new Request(url.origin + path), ctx, 900, async () => json(buildFrontierPayload(await fetchFrontier()), 200, 900));
  }
  if (path === "/api/health") {
    return json({ ok: true, service: "qaiz", version: VERSION, ts: Date.now(), build: buildProvenance(BUILD, env) }, 200, 0);
  }
  if (path === "/api/universe") {
    return json(universePayload(), 200, 3600);
  }
  if (path === "/api/presets") {
    return json({ presets: PRESETS, fields: SUMMARY_FIELDS }, 200, 3600);
  }

  /* ---- 市場のスナップショットに依存しないもの ----
   * 暦・予定・SNS は価格の収集が終わっていなくても出せる。見通しにもファクターにも入れない。 */
  if (path === "/api/almanac") {
    // 計算は数 ms だが Workers 無料枠の CPU は 10ms。1 時間単位で丸めてエッジにキャッシュする
    // キャッシュの鍵は正規化した値だけで作る。生のクエリを鍵にすると ?x=乱数 で毎回素通りされる
    const at = url.searchParams.get("at");
    const hour = Math.floor((at && isFinite(Date.parse(at)) ? Date.parse(at) : Date.now()) / 3600000) * 3600000;
    return cached(new Request(`${url.origin}${path}?at=${hour}`), ctx, 3600, () => json(buildAlmanac(hour), 200, 3600));
  }
  if (path === "/api/1q/today" || path === "/api/1q/questions") {
    return json(await buildQuestionDocument(path.endsWith("/today") ? "today" : "questions"), 200, 0);
  }
  if (path === "/api/calendar") {
    const days = Math.min(90, Math.max(1, Number(url.searchParams.get("days")) || 45));
    return cached(new Request(`${url.origin}${path}?days=${days}`), ctx, 900, () => json(buildCalendar(Date.now(), days), 200, 900));
  }
  if (path === "/api/social") {
    // 外部フェッチはリクエスト時に行い、cron の予算 (FETCH_BUDGET) を使わない。
    // 鍵はパスだけ。クエリを鍵に入れると ?x=乱数 の連打がそのまま外部 7 本への連打になる
    return cached(new Request(url.origin + path), ctx, 900, async () => json(await fetchSocial(), 200, 900));
  }

  /* ---- Point-in-Time ジャーナル (研究ラボとの接続点) ----
   *
   * スナップショット (meta) が無くても答えられる必要がある。PIT の記録は
   * 分析結果とは独立に積み上がるもので、「まだ分析が終わっていないから
   * PIT も見られない」では退避のタイミングを逃す。 */
  if (path === "/api/pit/status") {
    return json(await pitStatus(env), 200, 60);
  }

  if (path === "/api/pit/export") {
    // 1 回で返すのは最大 days 日ぶん (既定 3、上限 7)。全期間を 1 応答にすると、
    // 蓄積が進んだ時点で Worker のメモリと CPU を超える。続きは
    // X-QAIZ-PIT-Next-From の日付を from に渡して取りに来る。
    const from = url.searchParams.get("from") ?? undefined;
    const to = url.searchParams.get("to") ?? undefined;
    const daysParam = Number(url.searchParams.get("days"));
    const maxDays = Number.isFinite(daysParam) && daysParam >= 1
      ? Math.min(PIT_EXPORT_MAX_DAYS, Math.floor(daysParam))
      : PIT_EXPORT_DEFAULT_DAYS;
    const page = await loadPitPage(env, { from, to, maxDays });
    const headers: Record<string, string> = {
      "Content-Type": "application/x-ndjson; charset=utf-8",
      // 観測は追記のみで書き換わらないが、新しい観測が増えるのでキャッシュは短く
      "Cache-Control": "public, max-age=300",
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Expose-Headers": "X-QAIZ-PIT-Records, X-QAIZ-PIT-Next-From",
      "X-QAIZ-PIT-Records": String(page.records.length),
    };
    if (page.nextFrom) headers["X-QAIZ-PIT-Next-From"] = page.nextFrom;
    // NDJSON で返す。ラボ側は 1 行ずつ追記マージするので、配列より扱いやすい。
    return new Response(toNdjson(page.records), { status: 200, headers });
  }

  /* ---- 予測履歴 (スナップショットとは独立に積み上がる) ---- */
  if (path === "/api/forecasts") {
    return json(await loadScorecardSummary(env), 200, 300);
  }
  if (path.startsWith("/api/forecasts/")) {
    const symbol = decodeURIComponent(path.slice("/api/forecasts/".length));
    const ledger = await loadLedger(env, symbol);
    if (!ledger) return json({ error: `${symbol} の予測履歴はまだ無い` }, 404);
    return json(ledger, 200, 300);
  }

  /* ---- 現実世界の観測 (金融のスナップショットとは独立に積み上がる) ---- */
  if (path === "/api/physical") {
    const board = await loadBoard(env);
    if (!board) {
      return json({ error: "観測ボードはまだ無い (物理データの cron が 1 回も回っていない)" }, 404);
    }
    return json(board, 200, 600);
  }
  if (path === "/api/physical/fluctuations" && request.method === "GET") {
    return json(await loadFluctuations(env), 200, 300);
  }
  if (path === "/api/physical/sources") {
    return json(
      {
        note:
          "live は実物の応答で形を確かめて接続したもの。それ以外は未接続で、理由を terms に書いている。" +
          "無料・キー不要・形を実測済み、の 3 つが揃うまで接続しない。",
        summary: sourcesSummary(),
        sources: PHYSICAL_SOURCES,
      },
      200,
      3600
    );
  }
  if (path === "/api/physical/status") {
    const idx = await loadIndex(env);
    const ids = Object.keys(idx.series);
    return json(
      {
        runs: idx.runs,
        lastRunAt: idx.lastRunAt,
        nextGroup: PHYSICAL_GROUPS[idx.cursor % PHYSICAL_GROUPS.length],
        groups: idx.groups,
        series: ids.length,
        points: ids.reduce((a, id) => a + idx.series[id].n, 0),
        note: "各系列の at は、その値を初めて見た時刻。収集を始める前の履歴は「見えていた」ことにしていない。",
        seriesIndex: idx.series,
      },
      200,
      120
    );
  }
  if (path === "/api/physical/export") {
    // Full-history research archival. Paginate by stable series ID, never return
    // an unbounded collection or pretend an amended value was known originally.
    const after = url.searchParams.get("after");
    if (after !== null && !/^[A-Za-z0-9._-]{3,80}$/.test(after)) {
      return json({ error: "不正な after 系列 ID" }, 400);
    }
    const idx = await loadIndex(env);
    const { ids, nextAfter, totalSeries } = physicalExportPage(
      idx, after, Number(url.searchParams.get("limit") ?? 5)
    );
    const rows = await loadSeriesMany(env, ids);
    return json({
      schema: "qaiz.physical-export/1",
      generatedAt: new Date().toISOString(),
      columns: ["date", "firstValue", "firstSeenAt", "revisedValue", "revisedSeenAt"],
      note: "firstSeenAt が最初の available_at。後から届いた訂正値を過去時点の既知データとして扱わない。系列IDでページングし、外部へ定期保存すること。",
      totalSeries,
      selectedCount: ids.length,
      count: ids.filter((id) => !!rows[id]).length,
      missingIds: ids.filter((id) => !rows[id]),
      nextAfter,
      series: ids.flatMap((id) => rows[id] ? [rows[id]] : []),
    }, 200, 300);
  }
  if (path.startsWith("/api/physical/series/")) {
    const id = decodeURIComponent(path.slice("/api/physical/series/".length));
    if (!/^[A-Za-z0-9._-]{3,80}$/.test(id)) return json({ error: "不正な系列 ID" }, 400);
    const s = await kvGet<StoredSeries>(env, SERIES_PREFIX + id);
    if (!s) return json({ error: `${id} の観測はまだ無い` }, 404);
    return json(
      {
        id: s.id,
        columns: ["date", "firstValue", "firstSeenAt", "revisedValue", "revisedSeenAt"],
        note:
          "firstSeenAt がその値の available_at。検証で使ってよいのは、その時点で見えていた firstValue。" +
          "revisedValue は後から届いた訂正で、当時は見えていなかった。",
        points: s.points,
      },
      200,
      600
    );
  }
  if (path === "/api/physical/refresh" && request.method === "POST") {
    const auth = authorizeRefresh(request, env);
    if (!auth.ok) return json({ ok: false, error: auth.error }, auth.status);
    const g = url.searchParams.get("group");
    if (g !== null && !(PHYSICAL_GROUPS as readonly string[]).includes(g)) {
      return json({ ok: false, error: `group は ${PHYSICAL_GROUPS.join(" / ")} のいずれか` }, 400);
    }
    return json(await runPhysical(env, { group: (g ?? undefined) as PhysicalGroup | undefined }), 200, 0);
  }

  if (path === "/api/refresh" && request.method === "POST") {
    // 認証 → 重複排除の順。未認証の連打で枠を消費させない。
    const auth = authorizeRefresh(request, env);
    if (!auth.ok) return json({ ok: false, error: auth.error }, auth.status);
    const slot = await acquireRunSlot(env);
    if (!slot.acquired) {
      return new Response(
        JSON.stringify({ ok: false, error: "直前の実行から間隔が短い", retryAfterSec: slot.retryAfterSec }),
        {
          status: 429,
          headers: {
            "Content-Type": "application/json; charset=utf-8",
            "Cache-Control": "no-store",
            "Retry-After": String(slot.retryAfterSec),
            "Access-Control-Allow-Origin": "*",
          },
        }
      );
    }
    const shardParam = url.searchParams.get("shard");
    const snapshot = await runPipeline(env, {
      shard: shardParam !== null ? Number(shardParam) : undefined,
      recomputeAll: url.searchParams.get("full") === "1",
    });
    return json(
      {
        ok: true,
        generatedAt: snapshot.generatedAt,
        covered: snapshot.meta.covered,
        universeSize: snapshot.meta.universeSize,
        shard: snapshot.meta.shard,
        shards: snapshot.meta.shards,
        fetches: snapshot.meta.fetches,
        elapsedMs: snapshot.meta.elapsedMs,
        errors: snapshot.meta.errors,
      },
      200,
      0
    );
  }

  const meta = await loadMeta(env);
  if (!meta) {
    // 初回アクセス: バックグラウンドで生成を始め、クライアントにはポーリングを促す。
    // ここは認証なしで届くので、実行枠が取れたときだけ走らせる (ポーリングのたびに
    // パイプラインが多重起動するのを防ぐ)。
    const slot = await acquireRunSlot(env).catch(() => ({ acquired: false, retryAfterSec: 60 }));
    if (slot.acquired) ctx.waitUntil(runPipeline(env).catch(() => {}));
    return json(
      { status: "generating", message: "初回データを収集中。数十秒後に再読み込みしてください。" },
      503
    );
  }

  /* ---- 記録を要するエンドポイント ---- */
  const needsRecords =
    path === "/api/overview" ||
    path === "/api/atlas" ||
    path === "/api/screener" ||
    path === "/api/factors" ||
    path === "/api/compare" ||
    path === "/api/expectations" ||
    path === "/api/quality" ||
    path === "/api/quality/anomalies" ||
    path.startsWith("/api/symbol/");

  // 読めなかったら 500 にせず、空のデータと理由を返す (再検証の指摘: 壊れたストアで品質ページまで
  // 500 になり、中断の説明が読めなかった)。空のデータを正常に見せないよう、各応答に recordsError を付ける
  let recordsError: string | null = null;
  const records = needsRecords
    ? await loadRecords(env).catch((e) => {
        recordsError = e instanceof Error ? `${e.name}: ${e.message}`.slice(0, 200) : "unknown";
        console.error("loadRecords failed", recordsError);
        RECORDS_ERRORS.set(request, recordsError);
        return {} as Record<string, InstrumentRecord>;
      })
    : {};
  const list = Object.values(records);

  const needsOutlook =
    path === "/api/overview" || path === "/api/outlook" || path === "/api/atlas";
  const outlook = needsOutlook ? await loadOutlook(env) : null;

  switch (true) {
    case path === "/api/overview": {
      // ダッシュボードの初期描画に必要なものだけを 1 往復で返す。
      // 全レコードを載せると数百 KB になるので、上位だけ要約する。
      // 個別株 (5 因子) とファンド (2 因子) は土俵が違うので、同じ表に並べない。
      const top = runScreener(list, {
        roles: ["constituent"],
        sort: [{ field: "factors.composite", dir: "desc" }],
        limit: 25,
      });
      const bottom = runScreener(list, {
        roles: ["constituent"],
        sort: [{ field: "factors.composite", dir: "asc" }],
        limit: 10,
      });
      const fundTop = runScreener(list, {
        roles: ["sector-proxy"],
        sort: [{ field: "factors.composite", dir: "desc" }],
        limit: 12,
      });
      const macro = runScreener(list, {
        roles: ["macro", "benchmark"],
        sort: [{ field: "price.r1d", dir: "desc" }],
        limit: 40,
        fields: [
          "instrument.symbol", "instrument.nameJa", "instrument.region",
          "instrument.assetClass", "price.last", "price.currency",
          "price.r1d", "price.r1w", "price.r1m", "price.r3m", "price.ytd",
          "price.rangePosition52w", "technicals.rsi14",
        ],
      });
      return json({
        generatedAt: meta.generatedAt,
        version: meta.version,
        recordsError,
        regime: meta.regime,
        breadth: meta.breadth,
        sectors: meta.sectors,
        rotation: meta.rotation,
        correlation: meta.correlation,
        news: meta.news.slice(0, 24),
        newsBrief: meta.newsBrief ?? null,
        outlook,
        leaders: top,
        laggards: bottom,
        fundLeaders: fundTop,
        rankingNote:
          "leaders / laggards は個別株だけ (ファンダ込みの 5 因子)。fundLeaders はセクター代表 ETF だけ " +
          "(勢いと低ボラの 2 因子)。土俵が違うので点数を横に比べない。",
        macro,
        meta: meta.meta,
      });
    }

    case path === "/api/atlas": {
      const forecasts = await loadScorecardSummary(env).catch(() => null);
      const physical = await loadBoard(env).catch(() => null);
      return json(buildAtlas(meta, records, outlook, forecasts, Date.now(), physical), 200, 300);
    }

    case path === "/api/sectors": {
      const region = url.searchParams.get("region");
      const sectors = region
        ? meta.sectors.filter((s) => s.region === region)
        : meta.sectors;
      return json({ generatedAt: meta.generatedAt, sectors });
    }

    case path === "/api/rotation": {
      const region = url.searchParams.get("region");
      const rotation = region
        ? meta.rotation.filter((r) => r.region === region)
        : meta.rotation;
      return json({
        generatedAt: meta.generatedAt,
        method:
          "Zスコア正規化版 RS-Ratio / RS-Momentum (窓126日, モメンタム遅行10日)。" +
          "本家 JdK の平滑化とは異なるため絶対値は一致しない。",
        rotation,
      });
    }

    case path === "/api/breadth":
      return json({ generatedAt: meta.generatedAt, breadth: meta.breadth });

    case path === "/api/regime":
      return json({ generatedAt: meta.generatedAt, regime: meta.regime });

    case path === "/api/feed": {
      // gentaron.feed/1: ネットワーク (ハブのナレッジベース等) 向けの出口。地形の記述だけを出す
      const items = meta.regime ? [regimeItem(meta.regime, url.origin)] : [];
      return json(await withItemsSha256(buildFeed(items, meta.generatedAt ?? new Date().toISOString())));
    }

    case path === "/api/correlation":
      return json({ generatedAt: meta.generatedAt, correlation: meta.correlation });

    case path === "/api/news":
      return json({
        generatedAt: meta.generatedAt,
        brief: meta.newsBrief ?? null,
        news: meta.news,
      });

    case path === "/api/outlook": {
      if (!outlook) {
        return json(
          { error: "見通しがまだ生成されていない (初回のパイプライン実行待ち)" },
          404
        );
      }
      const region = url.searchParams.get("region");
      if (!region) return json({ generatedAt: meta.generatedAt, outlook });
      // 地域を絞る場合は、その地域の中で順位を振り直す。
      // 全体順位のまま抜き出すと「1位が無い一覧」になって読めない。
      const all = outlook.all.filter((r) => r.region === region);
      return json({
        generatedAt: meta.generatedAt,
        outlook: {
          ...outlook,
          bullish: outlook.bullish.filter((r) => r.region === region),
          bearish: outlook.bearish.filter((r) => r.region === region),
          all: all.map((r, i) => ({ ...r, rank: i + 1 })),
        },
      });
    }

    case path === "/api/quality/anomalies": {
      // 品質の meta に保存できるのは標本 40 件だけ (DO 1 値 128 KiB)。全件はいまの銘柄レコードから
      // その場で数え直して返す (ZERO-013)。保存済みの標本とは時刻が違いうるので generatedAt を併記する
      const all = findAnomalies(list);
      const byClass: Record<string, number> = {};
      for (const a of all) byClass[a.class ?? "unclassified"] = (byClass[a.class ?? "unclassified"] ?? 0) + 1;
      return json({
        schema: "qaiz.anomalies/1",
        recordsGeneratedAt: meta.generatedAt,
        records: list.length,
        total: all.length,
        byClass,
        anomalies: all,
      });
    }

    case path === "/api/quality": {
      const shards = meta.meta.shards;
      return json({
        generatedAt: meta.generatedAt,
        note:
          "更新時刻が新しいことと、価格が新しいことは別。ageHours は価格を取得してからの経過時間、" +
          "markets は各市場の最新取引日に追いついている銘柄数、stale は順位から外した古い銘柄。",
        schedule: {
          shards,
          intervalMinutes: 15,
          configuredCycleHours: Math.round(((shards * 15) / 60) * 100) / 100,
          hotSet: "指数・マクロ・セクター代表は、余った予算で別に取り直す (hotAgeHours が実測値)",
        },
        universeSize: meta.meta.universeSize,
        covered: meta.meta.covered,
        quality: meta.meta.quality ?? null,
        lastRun: {
          shard: meta.meta.shard,
          fetches: meta.meta.fetches,
          elapsedMs: meta.meta.elapsedMs,
          newsRefreshed: meta.meta.newsRefreshed ?? null,
          hotRefreshed: meta.meta.hotRefreshed ?? null,
          errors: meta.meta.errors,
          errorTotal: meta.meta.errorTotal ?? null,
          errorByKind: meta.meta.errorByKind ?? null,
          budgetSkippedTotal: meta.meta.budgetSkippedTotal ?? null,
          budgetSkippedByKind: meta.meta.budgetSkippedByKind ?? null,
          phaseMs: meta.meta.phaseMs ?? null,
          recordsSaved: meta.meta.recordsSaved ?? null,
          outlookSaved: meta.meta.outlookSaved ?? null,
        },
        // 書き込みをせずに中断した直近の回 (この回のデータは画面に出ていない)
        recordsError,
        lastAbortedRun: await kvGet<{ at: string; shard: number; stage: string; error: string }>(env, LAST_FAILURE_KEY).catch(() => null),
        ai: meta.newsBrief
          ? {
              briefMethod: meta.newsBrief.method,
              briefAsOf: meta.newsBrief.asOf,
              degradedReason: meta.newsBrief.degradedReason,
              sentimentMethods: meta.sectors.reduce<Record<string, number>>((a, x) => {
                if (x.sentiment) a[x.sentiment.method] = (a[x.sentiment.method] ?? 0) + 1;
                return a;
              }, {}),
            }
          : null,
        pit: meta.meta.pit ?? null,
        forecasts: meta.meta.forecasts ?? null,
        currency: currencyReport(list),
      });
    }

    case path === "/api/meta":
      return json({ generatedAt: meta.generatedAt, version: meta.version, meta: meta.meta });

    case path === "/api/screener": {
      let query: ScreenerQuery;
      if (request.method === "POST") {
        try {
          query = (await request.json()) as ScreenerQuery;
        } catch {
          return json({ error: "invalid JSON body" }, 400);
        }
      } else {
        const presetId = url.searchParams.get("preset");
        if (presetId) {
          const preset = PRESETS.find((p) => p.id === presetId);
          if (!preset) return json({ error: `unknown preset: ${presetId}` }, 404);
          const overrides = parseGetQuery(url);
          query = {
            ...preset.query,
            regions: overrides.regions ?? preset.query.regions,
            sectors: overrides.sectors ?? preset.query.sectors,
            limit: overrides.limit ?? preset.query.limit,
          };
        } else {
          query = parseGetQuery(url);
        }
      }
      const result = runScreener(list, query);
      return json({ generatedAt: meta.generatedAt, ...result });
    }

    case path === "/api/factors": {
      const region = url.searchParams.get("region");
      const sector = url.searchParams.get("sector");
      const group = url.searchParams.get("group") === "fund" ? "fund" : "equity";
      const result = runScreener(list, {
        roles: [group === "fund" ? "sector-proxy" : "constituent"],
        regions: region ? [region as RegionId] : undefined,
        sectors: sector ? [sector as SectorId] : undefined,
        sort: [{ field: "factors.composite", dir: "desc" }],
        limit: Number(url.searchParams.get("limit")) || 60,
        fields: [
          "instrument.symbol", "instrument.nameJa", "instrument.region", "instrument.sector",
          "factors.composite", "factors.value", "factors.quality", "factors.momentum",
          "factors.growth", "factors.lowVol", "factors.rank", "factors.peerCount",
          "valuation.score", "valuation.coverage", "quality.score", "growth.score",
          "technicals.compositeScore", "price.r3m", "price.r12m1m", "risk.vol252",
        ],
      });
      return json({
        generatedAt: meta.generatedAt,
        group,
        note:
          "group=equity は個別株 (5 因子、被覆 6 割以上)、group=fund はセクター代表 ETF (勢い・低ボラの 2 因子)。" +
          "順位も Z スコアも group の中だけで取っている。value/quality/growth はセクター内の相対評価。" +
          "ウェイトは設計値で、実データでの検証は済んでいない。",
        ...result,
      });
    }

    case path === "/api/compare": {
      const symbols = csvList(url.searchParams.get("symbols")) ?? [];
      if (symbols.length === 0) return json({ error: "symbols= が必要" }, 400);
      const found = symbols
        .map((s) => records[s])
        .filter((r): r is InstrumentRecord => !!r);
      const missing = symbols.filter((s) => !records[s]);
      return json({ generatedAt: meta.generatedAt, records: found, missing });
    }

    case path === "/api/expectations": {
      // 「株価が前提にしている成長」と「実績の成長」の差で並べる。
      // 上位は期待が実績より高い銘柄であって、割高の証明でも売り候補でもない。
      const rows = list
        .filter((r) => r.instrument.role === "constituent")
        .map((r) => ({ r, e: analyzeExpectations(r.fundamentals, r.consensus, r.instrument.currency) }));
      const reasons: Record<string, number> = {};
      for (const { e } of rows) {
        if (e.available) continue;
        const key = (e.reason ?? "不明").replace(/決算通貨 \S+ と取引通貨 \S+ が異なる/, "決算通貨と取引通貨が異なる").split("ため")[0].split(" (")[0];
        reasons[key] = (reasons[key] ?? 0) + 1;
      }
      const brief = ({ r, e }: (typeof rows)[number]) => ({
        symbol: r.instrument.symbol,
        nameJa: r.instrument.nameJa,
        region: r.instrument.region,
        sector: r.instrument.sector,
        marketCap: e.marketCap,
        fcfYield: e.fcfYield,
        implied: e.implied.map((x) => ({ r: x.discountRate, g: x.growth, beyond: x.beyond })),
        revenueGrowth: e.observedGrowth.revenueGrowth,
        revenue3yCagr: e.observedGrowth.revenue3yCagr,
        expectationGap: e.expectationGap,
        gapVsRecent: e.gaps.vsRecent,
        gapVs3y: e.gaps.vs3y,
        gapBasis: e.gapBasis,
        flagCount: e.flagCount,
        knownCount: e.knownCount,
        flags: e.checks.filter((c) => c.status === "flag").map((c) => c.label),
        reason: e.reason,
      });
      // FCF 利回りが小さすぎる銘柄は逆算が不安定なので順位に入れず、別枠で数だけ出す
      const fragile = rows.filter(({ e }) => e.expectationGap !== null && e.fragile);
      const ranked = rows.filter(({ e }) => e.expectationGap !== null && !e.fragile)
        .sort((a, b) => (b.e.expectationGap as number) - (a.e.expectationGap as number));
      const unprofitable = rows
        .filter(({ e }) => e.fcf !== null && e.fcf <= 0 && e.marketCap !== null)
        .sort((a, b) => (b.e.marketCap as number) - (a.e.marketCap as number));
      return json({
        generatedAt: meta.generatedAt,
        assumptions: DCF_ASSUMPTIONS,
        counts: { stocks: rows.length, ranked: ranked.length, fragile: fragile.length, excluded: reasons },
        fragile: fragile.sort((a, b) => (a.e.fcfYield as number) - (b.e.fcfYield as number)).slice(0, 20).map(brief),
        highest: ranked.slice(0, 30).map(brief),
        lowest: ranked.slice(-30).reverse().map(brief),
        unprofitable: unprofitable.slice(0, 20).map(brief),
      });
    }

    case path.startsWith("/api/symbol/"): {
      const symbol = decodeURIComponent(path.slice("/api/symbol/".length));
      const rec = records[symbol];
      // 銘柄データを読めなかったときに「存在しない (404)」と答えない (4 回目の検証の指摘)
      if (!rec && recordsError) return json({ error: "銘柄データを読み込めなかった", symbol, recordsError }, 503);
      if (!rec) {
        const known = getInstrument(symbol);
        return json(
          {
            error: known
              ? `${symbol} はユニバースにあるがまだ収集されていない (シャード更新待ち)`
              : `${symbol} はユニバースに存在しない`,
            universeMember: !!known,
          },
          404
        );
      }
      // ピア (同一セクター) の相対位置を一緒に返す。単体の PER だけ見せても
      // 判断できないので、比較対象を必ず添える。
      const peers = list
        .filter(
          (r) =>
            r.instrument.sector === rec.instrument.sector &&
            r.instrument.symbol !== symbol &&
            r.instrument.role === rec.instrument.role
        )
        .slice(0, 12)
        .map((r) => ({
          symbol: r.instrument.symbol,
          nameJa: r.instrument.nameJa,
          region: r.instrument.region,
          forwardPE: r.fundamentals?.forwardPE ?? null,
          priceToBook: r.fundamentals?.priceToBook ?? null,
          returnOnEquity: r.fundamentals?.returnOnEquity ?? null,
          r3m: r.price.r3m,
          composite: r.factors?.composite ?? null,
        }));
      // 期待の検証は保存しない (fundamentals から毎回再計算できる値は PIT に記録しない方針と同じ)
      const expectations = analyzeExpectations(rec.fundamentals, rec.consensus, rec.instrument.currency);
      return json({ generatedAt: meta.generatedAt, record: rec, peers, expectations });
    }

    case path.startsWith("/api/history/"): {
      const symbol = decodeURIComponent(path.slice("/api/history/".length));
      const series = await loadSeries(env, [symbol]);
      const s = series[symbol];
      if (!s) return json({ error: `${symbol} の価格系列が無い` }, 404);
      const points = Number(url.searchParams.get("points")) || 260;
      return json({
        symbol,
        name: s.name,
        currency: s.currency,
        source: s.source,
        fetchedAt: s.fetchedAt,
        bars: s.bars.slice(-Math.min(520, Math.max(30, points))),
      });
    }

    default:
      return json({ error: "not found", path }, 404);
  }
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    installEgressGuard();
    return withServedBy(await route(request, guardEnv(env), ctx), new URL(request.url).pathname.startsWith("/api/"));
  },

  async scheduled(c: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    installEgressGuard();
    return runScheduled(c, guardEnv(env), ctx);
  },
} satisfies ExportedHandler<Env>;

/** リクエストごとの「銘柄レコードを読めなかった」理由。モジュールの変数にすると同時のリクエストで混ざる */
const RECORDS_ERRORS = new WeakMap<Request, string>();

/** 応答した時点のコード。X-QAIZ-Commit (作ったコード) と食い違えば、古いキャッシュが返っている */
/**
 * Worker が作る応答 (API・アセットへの委譲) に付けるセキュリティヘッダ。
 * 静的アセットは public/_headers が付ける。既に付いているものは上書きしない。
 * API は JSON しか返さないので、CSP は「何も読み込ませない」最小のものにする。
 */
const API_SECURITY_HEADERS: Record<string, string> = {
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "Strict-Transport-Security": "max-age=31536000",
};
const API_CSP = "default-src 'none'; frame-ancestors 'none'; base-uri 'none'";

function decorate(headers: Headers, isApi: boolean): void {
  headers.set(SERVED_BY_HEADER, commitLabel(BUILD));
  for (const [k, v] of Object.entries(API_SECURITY_HEADERS)) if (!headers.has(k)) headers.set(k, v);
  if (isApi && !headers.has("Content-Security-Policy")) headers.set("Content-Security-Policy", API_CSP);
}

function withServedBy(res: Response, isApi = false): Response {
  try {
    decorate(res.headers, isApi);
    return res;
  } catch {
    // 不変ヘッダ (ASSETS の応答など) は複製してから付ける
    const copy = new Response(res.body, res);
    decorate(copy.headers, isApi);
    return copy;
  }
}

/**
 * AI 生成文の確認 (features["ai-generated-text"]) が済むまで、Workers AI を呼べない env を渡す。
 * 呼び出し側はもともと AI の失敗を語彙・規則ベースへの劣化として扱っている (src/ai/)。
 */
function guardEnv(env: Env): Env {
  if (aiAllowed()) return env;
  const blockedAi = {
    run: () => Promise.reject(new Error("Workers AI は停止中 (configs/data_rights.json の features.ai-generated-text)")),
  } as unknown as Env["AI"];
  return { ...env, AI: blockedAi };
}

/** 券の窓口: 接続元ごとに瞬間 10 回、以後 10 秒に 1 回 */
const PASS_LIMITER = new RateLimiter(10, 0.1);

/** 手動更新の窓口と、その窓口が動かす収集の仕事 */
const REFRESH_COLLECTORS: Record<string, "pipeline" | "physical"> = {
  "/api/refresh": "pipeline",
  "/api/physical/refresh": "physical",
};

async function route(request: Request, env: Env, ctx: ExecutionContext, use: "publish" | "mcp" = "publish"): Promise<Response> {
    const url = new URL(request.url);

    // MCP は許すヘッダーが違うので、下の専用の窓口が答える
    if (url.pathname === "/api/pass") {
      if (!PASS_LIMITER.take(request.headers.get("CF-Connecting-IP") ?? "unknown")) return json({ error: "too many requests", charged: false }, 429);
      return handlePass(request, env);
    }
    if (request.method === "OPTIONS" && url.pathname !== "/api/mcp") {
      return new Response(null, {
        status: 204,
        headers: {
          "Access-Control-Allow-Origin": "*",
          "Access-Control-Allow-Headers": "Content-Type, Authorization",
          "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
        },
      });
    }

    // AI のほうから見つけるための案内 (src/discovery.ts)。固定の文だけで、鍵も保存領域も使わない
    const guide = discovery(request);
    if (guide) return guide;

    // MCP (Claude / ChatGPT のコネクタ)。中身は同じ Worker の GET /api/* を内部で呼ぶだけ (src/mcp.ts)
    if (url.pathname === "/api/mcp") {
      // 招待制 (src/mcp-access.ts)。鍵が無ければ、中身にも保存領域にも触れずに返す
      const caller = request.method === "POST" ? await identify(request, env) : null;
      if (request.method === "POST" && !caller) return unauthorized();
      return handleMcp(
        request,
        (p) => route(new Request(url.origin + p, { method: "GET" }), env, ctx, "mcp"),
        undefined,
        (p) => decide(p, "mcp").allowed,
        async (calls) => {
          if (caller?.id === "pass") {
            const d = await drawPass(env, caller.key!, calls);
            return d.ok ? null : `回数券${d.reason === "expired" ? "の期限が切れています" : `の残り (${d.left} 回) が足りません`}。新しい券は ${url.origin}/pass`;
          }
          if (!caller || caller.limit === null) return null;
          const use = await spend(env, caller, calls);
          return use.ok ? null : `今月の無料枠 (${use.limit} 回) を使い切りました。毎月 1 日 09:00 (日本時間) に戻ります。続けて使うなら回数券: ${url.origin}/pass`;
        },
      );
    }

    if (url.pathname === "/api/compliance") {
      const response = json(compliancePayload(), 200, 0);
      response.headers.set("Cache-Control", "no-store");
      return response;
    }

    if (url.pathname.startsWith("/api/")) {
      // 関門: 許諾を確認していない出所に依存する公開面は、処理に入る前に 451 で止める。
      // 手動更新は、その仕事が触る出所の取得が許諾されているときだけ認証に進む
      const refreshJob = REFRESH_COLLECTORS[url.pathname];
      if (refreshJob) {
        if (!collectorAllowed(refreshJob)) {
          return blockedResponse({ allowed: false, path: url.pathname, label: "手動更新", reasons: ["取得が許諾されていない出所を含む収集"], missing: [] });
        }
      } else {
        const d = decide(url.pathname, use);
        if (!d.allowed) return blockedResponse(d);
        // 事実の 1 行回答は MCP の利用者向け。素の URL では配らない
        if (use === "publish" && url.pathname.startsWith(FAST_PREFIX)) return json({ error: "MCP の qaiz_fast から使う", start: "/pass" }, 403);
      }
      try {
        const res = await handleApi(request, env, ctx, url);
        const recErr = RECORDS_ERRORS.get(request);
        if (!recErr) return res;
        // 銘柄レコードを読めずに空のデータで答えた。空を正常に見せないよう、全応答に印を付ける
        const marked = new Response(res.body, res);
        marked.headers.set("X-QAIZ-Records-Error", recErr.replace(/[^\x20-\x7e]/g, "?"));
        marked.headers.set("Cache-Control", "no-store");
        return marked;
      } catch (e) {
        // 例外の中身をレスポンスに載せない。スタックトレースや内部パスが
        // そのまま外に出るうえ、この API は認証なしで誰でも叩ける。
        // 調査に必要な情報はログ側に出す (`wrangler tail` で読める)。
        console.error("api error", url.pathname, e);
        return json({ error: "internal error", path: url.pathname }, 500);
      }
    }

    // URL そのものが鍵のページ。合言葉が違えば、ふつうの 404 と見分けがつかない
    return (await sealedPage(request, env.ASSETS)) ?? env.ASSETS.fetch(request);
}

async function runScheduled(c: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    // cron は 2 本ある (wrangler.toml)。発火ごとにサブリクエストの上限は別勘定なので、
    // 物理データの収集を分けておけば、価格の収集の予算を 1 本も食わない。
    // 収集は、その仕事が触る出所すべての取得が許諾されているときだけ動かす (COMPLIANCE.md)。
    // 止めている間も蓄積済みのデータは消さない。外向きの fetch は egress 関門でも止まる (二重の鍵)
    const economyOpen = PARTS.some((p) => decide(ECONOMY_PREFIX + p).allowed);
    if (c.cron === PHYSICAL_CRON) {
      // 株と経済の取り置き。台帳で開いている部品だけを取りに行く (閉じていれば 1 本も出ない)
      if (economyOpen) ctx.waitUntil(captureEconomy(env, new Date(c.scheduledTime)).then(() => undefined));
      // World Field の日次記録はここに相乗りする (その UTC 日の初回だけ書く。cron を増やさない)
      if (collectorAllowed("physical")) ctx.waitUntil(runPhysical(env).then(() => undefined));
      if (collectorAllowed("worldfield")) ctx.waitUntil(captureWorldField(env).then(() => undefined, () => undefined));
      if (collectorAllowed("fx")) ctx.waitUntil(captureFX(env, c.scheduledTime).catch(error => console.error("FX schedule", error)));
      return;
    }
    if (economyOpen) ctx.waitUntil(fillEconomy(env, new Date(c.scheduledTime)).catch((e) => console.error("economy fill", e)));
    if (collectorAllowed("pipeline")) ctx.waitUntil(runPipeline(env));
}
