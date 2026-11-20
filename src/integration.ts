/**
 * QAIZ × UNDERCURRENT: read-only federation, not a factor engine.
 *
 * Three deliberately separate clocks:
 * - marketGeneratedAt: QAIZ calculation time (not latest individual bar time)
 * - world.generatedAt: UNDERCURRENT snapshot time
 * - availableAt: first point when this particular world export could have been seen
 *
 * Never persist or send the upstream news into the QAIZ forecasting/outlook pipeline.
 * World impact is an editorial priority score; it is NOT a financial forecast.
 */
import type { Snapshot } from "./types.ts";
import type { PhysicalBoard } from "./physical/board.ts";
import type { FrontierFeed } from "./frontier.ts";

export const UNIFIED_SCHEMA = "qaiz.unified-observation/1";
export const WORLD_SCHEMA = "gentaron.world-events/1";
export const DEFAULT_WORLD_URL = "https://seoaiweb.netlify.app/api/intelligence";
export const WORLD_STALE_AFTER_MS = 9 * 60 * 60 * 1000;
const MAX_BODY_BYTES = 256_000;

export interface FederatedEvent {
  id: string;
  title: string;
  category: string;
  categoryLabel: string;
  impact: number | null;
  eventAt: string | null;
  availableAt: string;
  status: "unverified";
  corroboration: string;
  sourceCount: number;
  publisherCount: number;
  evidence: { source: string; title: string; url: string; at: string | null }[];
  caution: string;
}

export interface FederatedTrend {
  id: string;
  term: string;
  language: string;
  category: string;
  trendScore: number | null;
  velocity: number | null;
  sourceCount: number;
  sources: string[];
  status: string;
  firstSeenAt: string | null;
  availableAt: string;
}

export interface WorldFeed {
  status: "ok" | "stale" | "unavailable" | "invalid";
  generatedAt: string | null;
  ageHours: number | null;
  sourceUrl: string;
  note: string;
  coverage: { up: number | null; total: number | null; excluded: number | null } | null;
  events: FederatedEvent[];
  trends: FederatedTrend[];
}

type MarketMeta = Omit<Snapshot, "records" | "outlook"> | null;
type Fetcher = typeof fetch;

const str = (x: unknown, limit = 200): string =>
  typeof x === "string" ? x.slice(0, limit) : "";
const finite = (x: unknown): number | null =>
  typeof x === "number" && Number.isFinite(x) ? x : null;
const safeInt = (x: unknown): number => {
  const v = finite(x);
  return v === null ? 0 : Math.max(0, Math.floor(v));
};
function iso(x: unknown): string | null {
  if (typeof x !== "string" && typeof x !== "number") return null;
  const n = typeof x === "number" ? x : Date.parse(x);
  return Number.isFinite(n) ? new Date(n).toISOString() : null;
}
function httpsUrl(raw: unknown): string {
  if (typeof raw !== "string") return "";
  try {
    const u = new URL(raw);
    if (u.protocol !== "https:" || u.username || u.password) return "";
    return u.toString();
  } catch { return ""; }
}
export function worldSourceUrl(configured?: string): string {
  // The source is controlled by the deployment, never by a user query string.
  const raw = configured?.trim() || DEFAULT_WORLD_URL;
  const url = new URL(raw);
  if (url.protocol !== "https:" || url.username || url.password ||
      !/^[a-z0-9.-]+$/i.test(url.hostname) ||
      url.hostname === "localhost" || url.hostname.endsWith(".localhost") ||
      url.hostname.endsWith(".internal") ||
      /^\d+(?:\.\d+){3}$/.test(url.hostname) ||
      url.port || url.search || url.hash || url.pathname !== "/api/intelligence") {
    throw new Error("invalid UNDERCURRENT_INTELLIGENCE_URL");
  }
  return url.toString();
}

const degraded = (sourceUrl: string, status: WorldFeed["status"], note: string): WorldFeed =>
  ({ status, generatedAt: null, ageHours: null, sourceUrl, note, coverage: null, events: [], trends: [] });

/**
 * Fetch a bounded, schema-checked public feed.
 * Fail closed on redirects, malformed payloads, source mismatches and time drift.
 * The UI stays usable even if the Netlify site has not been deployed.
 */
export async function fetchWorldFeed(
  configuredUrl: string | undefined,
  now: number = Date.now(),
  request: Fetcher = fetch
): Promise<WorldFeed> {
  let sourceUrl: string;
  try { sourceUrl = worldSourceUrl(configuredUrl); }
  catch { return degraded(DEFAULT_WORLD_URL, "invalid", "設定された接続先URLが不正です"); }
  try {
    const response = await request(sourceUrl, {
      method: "GET",
      // Workers does not implement redirect="error". Manual + an explicit 3xx
      // rejection avoids following untrusted Location headers (SSRF defense).
      redirect: "manual",
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(4500),
    });
    if (!response.ok) return degraded(sourceUrl, "unavailable", "UNDERCURRENT API HTTP " + response.status);
    const size = Number(response.headers.get("content-length"));
    if (Number.isFinite(size) && size > MAX_BODY_BYTES) return degraded(sourceUrl, "invalid", "データが大きすぎます");
    if (!(response.headers.get("content-type") || "").includes("application/json")) {
      return degraded(sourceUrl, "invalid", "JSON以外の応答を拒否しました");
    }
    const body = await response.text();
    if (body.length > MAX_BODY_BYTES) return degraded(sourceUrl, "invalid", "データが大きすぎます");
    const raw: unknown = JSON.parse(body);
    if (!raw || typeof raw !== "object") return degraded(sourceUrl, "invalid", "不正なJSONです");
    const data = raw as Record<string, unknown>;
    if (data.schema !== WORLD_SCHEMA || data.system !== "UNDERCURRENT" || !Array.isArray(data.events)) {
      return degraded(sourceUrl, "invalid", "フィードの形式・提供元が一致しません");
    }
    const generatedAt = iso(data.generatedAt);
    const t = generatedAt ? Date.parse(generatedAt) : NaN;
    if (!generatedAt || t > now + 5 * 60_000) return degraded(sourceUrl, "invalid", "更新時刻が不正です");
    const ageMs = Math.max(0, now - t);
    const events: FederatedEvent[] = [];
    for (const e of data.events.slice(0, 30)) {
      if (!e || typeof e !== "object") continue;
      const item = e as Record<string, unknown>;
      if (item.verificationStatus !== "unverified" || item.sourceSystem !== "UNDERCURRENT") continue;
      const title = str(item.title, 300);
      const id = str(item.id, 100);
      if (!title || !id) continue;
      const evtAt = finite(item.at);
      const availableAt = iso(item.availableAt);
      if (evtAt !== null && evtAt > now + 5 * 60_000) continue;
      // Publishing/observation availability must not predate the source snapshot.
      if (!availableAt || Date.parse(availableAt) < t) continue;
      const evRaw = Array.isArray(item.evidence) ? item.evidence : [];
      const evidence = evRaw.slice(0, 5).flatMap((entry: unknown) => {
        if (!entry || typeof entry !== "object") return [];
        const v = entry as Record<string, unknown>;
        const url = httpsUrl(v.url);
        if (!url) return [];
        return [{ source: str(v.source, 60), title: str(v.title, 300), url, at: finite(v.ts) === null ? null : new Date(v.ts as number).toISOString() }];
      });
      events.push({
        id, title, category: str(item.category, 50),
        categoryLabel: str(item.categoryLabel, 60),
        impact: finite(item.impact), eventAt: evtAt === null ? null : new Date(evtAt).toISOString(),
        availableAt, status: "unverified",
        corroboration: str(item.corroborationStatus, 120),
        sourceCount: safeInt(item.sourceCount), publisherCount: safeInt(item.publisherCount),
        evidence,
        caution: str(item.caution, 300),
      });
    }
    // Trend heat scores are only relative within this UNDERCURRENT collection.
    // They never become quantitative market features.
    const trends: FederatedTrend[] = [];
    if (Array.isArray(data.trends)) {
      for (const rawTerm of data.trends.slice(0, 50)) {
        if (!rawTerm || typeof rawTerm !== "object") continue;
        const item = rawTerm as Record<string, unknown>;
        const id = str(item.id, 100), term = str(item.term, 120);
        const availableAt = iso(item.availableAt);
        if (!id || !term || !availableAt || Date.parse(availableAt) < t) continue;
        const score = finite(item.trendScore);
        trends.push({
          id, term, language: str(item.language, 8),
          category: str(item.category, 60),
          trendScore: score !== null && score >= 0 && score <= 100 ? score : null,
          velocity: finite(item.velocity),
          sourceCount: Math.min(14, safeInt(item.sourceCount)),
          sources: Array.isArray(item.sources)
            ? item.sources.filter((v): v is string => typeof v === "string").slice(0, 6).map((v) => v.slice(0, 45))
            : [],
          status: str(item.status, 24),
          firstSeenAt: iso(item.firstSeenAt),
          availableAt,
        });
      }
    }
    const cv = data.sourceCoverage && typeof data.sourceCoverage === "object"
      ? data.sourceCoverage as Record<string, unknown> : null;
    return {
      status: ageMs > WORLD_STALE_AFTER_MS ? "stale" : "ok",
      generatedAt,
      ageHours: Math.round(ageMs / 36_000) / 100,
      sourceUrl,
      note: "未検証の話題抽出です。重要度は報道の真偽・市場への影響・価格予測ではありません。",
      coverage: cv ? { up: finite(cv.up), total: finite(cv.total), excluded: finite(cv.excluded) } : null,
      events,
      trends,
    };
  } catch {
    return degraded(sourceUrl, "unavailable", "接続失敗・タイムアウト・無効な応答");
  }
}

export function buildUnifiedObservation(
  meta: MarketMeta,
  physical: PhysicalBoard | null,
  world: WorldFeed,
  now: number = Date.now(),
  frontier: FrontierFeed[] = []
) {
  const marketAt = iso(meta?.generatedAt);
  const marketAgeHours = marketAt ? Math.round(Math.max(0, now - Date.parse(marketAt)) / 36_000) / 100 : null;
  return {
    schema: UNIFIED_SCHEMA,
    generatedAt: new Date(now).toISOString(),
    disclaimer: "市場・潮流・物理観測・研究フロンティアは別々の測定軸です。合成スコア・因果関係・売買推奨は作りません。",
    sources: {
      qaiz: {
        status: !meta ? "unavailable" : marketAgeHours !== null && marketAgeHours > 30 ? "stale" : "ok",
        generatedAt: marketAt,
        ageHours: marketAgeHours,
        covered: meta?.meta?.covered ?? null,
        universeSize: meta?.meta?.universeSize ?? null,
        note: "集計更新時刻です。個々の銘柄の価格時刻ではありません。",
      },
      undercurrent: {
        status: world.status, generatedAt: world.generatedAt,
        ageHours: world.ageHours, url: world.sourceUrl, coverage: world.coverage,
        note: world.note,
      },
      physical: {
        status: !physical ? "unavailable" :
          (now - Date.parse(physical.generatedAt) > 30 * 3_600_000 ? "stale" : "ok"),
        generatedAt: physical?.generatedAt ?? null,
        note: "物理観測は仮説であり、市場との関連は未検証です。",
      },
      ...Object.fromEntries(frontier.map((f) => [f.key, {
        status: f.status, generatedAt: f.generatedAt, ageHours: f.ageHours,
        url: f.sourceUrl, integrity: f.integrity, health: f.health, note: f.note,
      }])),
    },
    market: meta ? { regime: meta.regime, breadth: meta.breadth } : null,
    physical: physical ? {
      coverage: physical.coverage,
      notable: physical.items.filter((x) => x.notable).slice(0, 12).map((x) => ({
        id: x.id, title: x.title, domain: x.domain, source: x.source,
        unit: x.unit, historical: x.historical, anomaly: x.anomaly,
        marketRelevance: "unverified" as const,
      })),
      events: physical.events.slice(0, 12).map((x) => ({
        id: x.id, title: x.title, source: x.source, time: x.t,
        firstSeenAt: x.at, url: httpsUrl(x.url), kind: x.kind,
      })),
    } : null,
    world: { events: world.events, trends: world.trends },
    frontier: frontier.map((f) => ({
      key: f.key, repo: f.repo, label: f.label, site: f.site, status: f.status,
      topics: f.topics, items: f.items.slice(0, 12),
    })),
    boundaries: {
      researchToMarketFactors: "disabled",
      worldToMarketFactors: "disabled",
      physicalToMarketFactors: "disabled",
      scoreComparability: "none",
      investmentAdvice: false,
      forecastBackfill: false,
    },
  };
}
