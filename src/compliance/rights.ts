import registryJson from "../../configs/data_rights.json" with { type: "json" };

/**
 * データの権利台帳と、それを使う 3 つの関門 (取得・公開・助言的表示)。
 *
 * 原則は deny-by-default。台帳に無いもの、台帳にあっても所有者が許諾を確認していない
 * もの (licenseStatus が cleared でない、または証拠・確認者・確認日が欠けている) は
 *   - 取得しない (外向きの fetch を止める。src/compliance/egress.ts)
 *   - 公開しない (/api/* は 451、MCP の道具一覧から外す)
 *   - 助言的な表示 (見通し・ランキング・スクリーナー・予測) は、データの許諾とは別に
 *     features.advisory が cleared になるまで出さない
 *
 * cleared にできるのは所有者 (人間) だけ。コードやテストやエージェントが書き換えない。
 * 蓄積済みのデータは消さない。読み出し口を閉じるだけ。
 */

export type LicenseStatus = "cleared" | "unverified" | "blocked";
export type Permission = "allowed" | "prohibited" | "unknown";

export interface SourceRights {
  id: string;
  name: string;
  category: string;
  hosts: string[];
  usedFor: string[];
  licenseStatus: LicenseStatus;
  automatedAccess: Permission;
  commercialUse: Permission;
  redistribution: Permission;
  mcpDistribution: Permission | "blocked";
  attributionRequired: boolean;
  attribution: string | null;
  reviewedAt: string | null;
  expiresAt?: string | null;
  nextReviewAt?: string | null;
  revokedAt?: string | null;
  reviewer: string | null;
  evidence: string[];
  notes: string;
}

export interface FeatureRights {
  status: LicenseStatus;
  reviewer: string | null;
  reviewedAt: string | null;
  expiresAt?: string | null;
  nextReviewAt?: string | null;
  revokedAt?: string | null;
  evidence: string[];
  notes: string;
}

export interface RightsRegistry {
  schema: string;
  policy: "deny-by-default";
  updatedAt: string;
  howToClear?: string;
  statuses?: Record<string, string>;
  features: Record<string, FeatureRights>;
  sources: SourceRights[];
}

type RecordValue = Record<string, unknown>;
const record = (v: unknown): v is RecordValue => typeof v === "object" && v !== null && !Array.isArray(v);
const nonblank = (v: unknown): v is string => typeof v === "string" && !!v.trim();
const strings = (v: unknown): v is string[] => Array.isArray(v) && v.every(nonblank);
const calendarDate = (v: unknown): v is string => {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v) || v < "0001-01-01") return false;
  const d = new Date(v + "T00:00:00Z");
  return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === v;
};
const status = (v: unknown) => ["cleared", "unverified", "blocked"].some(x => x === v);
const permission = (v: unknown) => ["allowed", "prohibited", "unknown"].some(x => x === v);
const nullableText = (v: unknown) => v === null || nonblank(v);
const nullableDate = (v: unknown) => v === null || calendarDate(v);
const reviewKeys = ["reviewer", "reviewedAt", "evidence", "notes", "expiresAt", "nextReviewAt", "revokedAt"];
const onlyKeys = (v: RecordValue, keys: string[]) => Object.keys(v).every(k => keys.includes(k));
function validReview(v: RecordValue, cleared: boolean): boolean {
  return nullableText(v.reviewer) && nullableDate(v.reviewedAt) && strings(v.evidence) &&
    typeof v.notes === "string" && ["expiresAt", "nextReviewAt", "revokedAt"].every(k => !(k in v) || nullableDate(v[k])) &&
    (!cleared || (nonblank(v.reviewer) && calendarDate(v.reviewedAt) && v.evidence.length > 0 &&
      calendarDate(v.expiresAt) && calendarDate(v.nextReviewAt) && v.expiresAt >= v.reviewedAt && v.nextReviewAt >= v.reviewedAt));
}
export function validateRegistry(value: unknown): RightsRegistry {
  const fail = (): never => { throw new Error("Invalid rights registry; publication and collection disabled"); };
  if (!record(value)) return fail();
  if (!onlyKeys(value, ["schema","policy","updatedAt","howToClear","statuses","features","sources"]) ||
      value.schema !== "qaiz.data-rights/1" || value.policy !== "deny-by-default" || !calendarDate(value.updatedAt) ||
      ("howToClear" in value && !nonblank(value.howToClear)) ||
      ("statuses" in value && (!record(value.statuses) || !Object.entries(value.statuses).every(([k,v]) => status(k) && nonblank(v)))) ||
      !record(value.features) || !Array.isArray(value.sources)) return fail();
  for (const [key, f] of Object.entries(value.features)) {
    if (!nonblank(key) || !record(f) || !onlyKeys(f, ["status", ...reviewKeys]) || !status(f.status) || !validReview(f, f.status === "cleared")) return fail();
  }
  const ids = new Set<string>();
  for (const s of value.sources) {
    if (!record(s) || !onlyKeys(s, ["id","name","category","hosts","usedFor","licenseStatus","automatedAccess","commercialUse","redistribution","mcpDistribution","attributionRequired","attribution", ...reviewKeys]) ||
        !nonblank(s.id) || ids.has(s.id) || !nonblank(s.name) || !nonblank(s.category) ||
        !strings(s.hosts) || !s.hosts.every(h => /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(h)) ||
        !strings(s.usedFor) || !status(s.licenseStatus) || !permission(s.automatedAccess) || !permission(s.commercialUse) ||
        !permission(s.redistribution) || !(permission(s.mcpDistribution) || s.mcpDistribution === "blocked") ||
        typeof s.attributionRequired !== "boolean" || !nullableText(s.attribution) || !validReview(s, s.licenseStatus === "cleared")) return fail();
    ids.add(s.id);
  }
  return value as unknown as RightsRegistry;
}
export const REGISTRY = validateRegistry(registryJson);

/**
 * テスト専用の差し替え口。許諾済みの台帳を与えると、許諾後の振る舞い (旧来の API) を検査できる。
 * 本番のコードはこれを呼ばない (test/compliance.test.ts がソースを検査する)。
 * 差し替えた台帳にも証拠・確認者・確認日が要るので、ここを通しても「確認なしで通る」ことはない。
 */
let active: RightsRegistry = REGISTRY;
export function useRegistryForTesting(reg: RightsRegistry | null): void {
  active = reg ?? REGISTRY;
}
export function activeRegistry(): RightsRegistry {
  return active;
}

/** 確認の記録が揃っているか。cleared と書いてあるだけでは通さない */
function reviewed(x: { reviewer: string | null; reviewedAt: string | null; evidence: string[]; expiresAt?: string | null; nextReviewAt?: string | null; revokedAt?: string | null }): boolean {
  if (typeof x.reviewer !== "string" || !x.reviewer.trim() ||
      typeof x.reviewedAt !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(x.reviewedAt) ||
      !strings(x.evidence) || !x.evidence.length) return false;
  const today = new Date().toISOString().slice(0, 10);
  if (x.revokedAt != null) return false;
  for (const deadline of [x.expiresAt, x.nextReviewAt]) {
    if (deadline != null && (!calendarDate(deadline) || deadline < x.reviewedAt || deadline <= today)) return false;
  }
  const date = new Date(x.reviewedAt + "T00:00:00Z");
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === x.reviewedAt &&
    x.reviewedAt >= "0001-01-01" && x.reviewedAt <= new Date().toISOString().slice(0, 10);
}

export function sourceCleared(s: SourceRights | undefined): boolean {
  return !!s && s.licenseStatus === "cleared" && reviewed(s);
}

export type Use = "collect" | "publish" | "mcp";

/** その用途に使ってよいか。用途ごとに要る許可が増える (取得 ⊂ 公開 ⊂ MCP 配布) */
export function sourceAllows(s: SourceRights | undefined, use: Use): boolean {
  if (!["collect", "publish", "mcp"].includes(use) || !s || !sourceCleared(s)) return false;
  if (s.automatedAccess !== "allowed") return false;
  if (use === "collect") return true;
  if (s.redistribution !== "allowed" || s.commercialUse !== "allowed") return false;
  if (use === "publish") return true;
  return s.mcpDistribution === "allowed";
}

export function featureCleared(reg: RightsRegistry, name: string): boolean {
  const f = reg.features?.[name];
  return !!f && f.status === "cleared" && reviewed(f);
}

export function findSource(reg: RightsRegistry, id: string): SourceRights | undefined {
  return reg.sources.find((s) => s.id === id);
}

/** 全部の出所が、その用途で許諾済みか。1 つでも欠ければ false (空の依存は「自前」なので true) */
export function allAllow(reg: RightsRegistry, ids: readonly string[], use: Use): boolean {
  return ids.every((id) => sourceAllows(findSource(reg, id), use));
}

/** 外向きの通信を許すホスト。取得が許諾された出所のホストだけ */
export function collectableHosts(reg: RightsRegistry): Set<string> {
  const out = new Set<string>();
  for (const s of reg.sources) if (sourceAllows(s, "collect")) for (const h of s.hosts) out.add(h.toLowerCase());
  return out;
}

/* ------------------------------------------------------------------
 * 公開面 (/api/*) と出所の対応。ここに無いパスは常に止める (deny-by-default)。
 * sources が空のものは自前の計算・自前の転記だけでできている。
 * ------------------------------------------------------------------ */

export interface Surface {
  /** 完全一致か、末尾が / のものは前方一致 */
  path: string;
  label: string;
  sources: readonly string[];
  /** 投資判断に近い表示 (見通し・ランキング・スクリーナー・予測)。features.advisory も要る */
  advisory?: boolean;
  /** Workers AI の生成文を含む。features["ai-generated-text"] も要る */
  aiText?: boolean;
}

const MARKET = ["yahoo-finance", "stooq"] as const;
const NEWS = ["yahoo-finance", "news-cnbc", "news-dowjones", "news-nhk", "news-reuters-worjp", "news-cointelegraph"] as const;
const SOCIAL = ["reddit", "mastodon-social"] as const;
const PHYSICAL = ["imf-portwatch", "nasa-power", "usgs-earthquakes", "gdacs", "noaa-swpc", "neso-carbon", "us-treasury-fiscaldata"] as const;
const FX = ["frankfurter", "fed-rss", "ecb-rss", "boj-rss", "undercurrent"] as const;
const FRONTIER = ["frontier-mpl", "frontier-orbital"] as const;

export const OWN_SURFACES: readonly Surface[] = [
  { path: "/api/1q/today", label: "今日の問い", sources: [] },
  { path: "/api/1q/questions", label: "問いの候補と根拠", sources: [] },
  { path: "/api/health", label: "稼働確認", sources: [] },
  { path: "/api/compliance", label: "権利台帳と停止状況", sources: [] },
  { path: "/api/almanac", label: "暦 (天文計算・暦法。外部データなし)", sources: [] },
  { path: "/api/calendar", label: "予定 (手で転記した公表予定と天文イベント)", sources: [] },
];

export const SURFACES: readonly Surface[] = [
  ...OWN_SURFACES,
  { path: "/api/universe", label: "ユニバース", sources: MARKET },
  { path: "/api/meta", label: "収集の状態", sources: MARKET },
  { path: "/api/sectors", label: "地域×セクター集計", sources: MARKET },
  { path: "/api/symbol/", label: "個別銘柄", sources: MARKET, advisory: true },
  { path: "/api/compare", label: "横並び", sources: MARKET, advisory: true },
  { path: "/api/history/", label: "日次バー", sources: MARKET },
  { path: "/api/rotation", label: "ローテーション", sources: MARKET, advisory: true },
  { path: "/api/breadth", label: "市場の幅", sources: MARKET },
  { path: "/api/correlation", label: "相関", sources: MARKET },
  { path: "/api/quality", label: "データ品質", sources: MARKET },
  { path: "/api/quality/anomalies", label: "異常値", sources: MARKET },
  { path: "/api/pit/status", label: "PIT 蓄積状況", sources: MARKET },
  { path: "/api/pit/export", label: "PIT 退避", sources: MARKET },
  { path: "/api/overview", label: "概況", sources: [...MARKET, ...NEWS], advisory: true, aiText: true },
  { path: "/api/regime", label: "レジーム", sources: MARKET, advisory: true },
  { path: "/api/screener", label: "スクリーナー", sources: MARKET, advisory: true },
  { path: "/api/presets", label: "スクリーナーのプリセット", sources: MARKET, advisory: true },
  { path: "/api/factors", label: "ファクターランキング", sources: MARKET, advisory: true },
  { path: "/api/atlas", label: "全銘柄の地形", sources: MARKET, advisory: true },
  { path: "/api/outlook", label: "セクター見通し", sources: MARKET, advisory: true },
  { path: "/api/expectations", label: "期待の検証", sources: MARKET, advisory: true },
  { path: "/api/forecasts", label: "予測履歴", sources: MARKET, advisory: true },
  { path: "/api/forecasts/", label: "予測履歴 (銘柄)", sources: MARKET, advisory: true },
  { path: "/api/feed", label: "ネットワーク向けフィード", sources: MARKET, advisory: true },
  { path: "/api/news", label: "ニュースと AI 要約", sources: NEWS, aiText: true },
  { path: "/api/social", label: "SNS", sources: SOCIAL },
  { path: "/api/physical", label: "現実世界の観測", sources: PHYSICAL },
  { path: "/api/physical/sources", label: "現実世界のデータ源一覧", sources: PHYSICAL },
  { path: "/api/physical/status", label: "現実世界の収集状況", sources: PHYSICAL },
  { path: "/api/physical/fluctuations", label: "現実世界の変動", sources: PHYSICAL },
  { path: "/api/physical/series/", label: "現実世界の系列", sources: PHYSICAL },
  { path: "/api/physical/export", label: "現実世界の退避", sources: PHYSICAL },
  { path: "/api/fx", label: "FX", sources: FX, advisory: true },
  { path: "/api/worldfield", label: "World Field", sources: ["undercurrent", ...PHYSICAL] },
  { path: "/api/worldfield/history", label: "World Field 履歴", sources: ["undercurrent", ...PHYSICAL] },
  { path: "/api/frontier", label: "研究フロンティア", sources: FRONTIER },
  { path: "/api/unified", label: "統合観測", sources: [...MARKET, ...PHYSICAL, "undercurrent", ...FRONTIER], advisory: true },
];

/** 収集の仕事と、その仕事が触る出所 (cron と手動更新の関門) */
export const COLLECTORS = {
  pipeline: [...MARKET, ...NEWS] as readonly string[],
  physical: PHYSICAL as readonly string[],
  worldfield: ["undercurrent", ...PHYSICAL] as readonly string[],
  fx: FX as readonly string[],
} as const;
export type Collector = keyof typeof COLLECTORS;

export function findSurface(path: string): Surface | undefined {
  // 完全一致を優先し、次に一番長い前方一致
  const exact = SURFACES.find((s) => s.path === path);
  if (exact) return exact;
  return SURFACES.filter((s) => s.path.endsWith("/") && path.startsWith(s.path))
    .sort((a, b) => b.path.length - a.path.length)[0];
}

export interface Decision {
  allowed: boolean;
  path: string;
  label: string | null;
  /** 止めた理由 (人が読む文) */
  reasons: string[];
  /** 許諾が足りない出所 */
  missing: string[];
}

/** その公開面を、その経路 (publish = 画面と API、mcp = MCP 配布) で出してよいか */
export function decide(path: string, use: "publish" | "mcp" = "publish", reg: RightsRegistry = active): Decision {
  const s = findSurface(path);
  if (!s) {
    return { allowed: false, path, label: null, reasons: ["台帳に登録されていない公開面 (deny-by-default)"], missing: [] };
  }
  const missing = s.sources.filter((id) => !sourceAllows(findSource(reg, id), use));
  const reasons: string[] = [];
  if (missing.length) reasons.push(`許諾を確認していない出所: ${missing.join(", ")}`);
  // Data rights alone never authorize a public release; each surface needs an independent curation review.
  if (s.sources.length && !featureCleared(reg, `public-curation:${s.path}`)) reasons.push("公開面のキュレーション審査 (public-curation) が未確認");
  if (s.advisory && !featureCleared(reg, "advisory")) reasons.push("投資判断に近い表示 (advisory) は法的確認が済むまで出さない");
  if (s.aiText && !featureCleared(reg, "ai-generated-text")) reasons.push("AI 生成文 (ai-generated-text) は透明性表示と確認が済むまで出さない");
  return { allowed: reasons.length === 0, path, label: s.label, reasons, missing };
}

export function collectorAllowed(job: Collector, reg: RightsRegistry = active): boolean {
  return allAllow(reg, COLLECTORS[job], "collect");
}

/** AI 処理 (Workers AI) を動かしてよいか */
export function aiAllowed(reg: RightsRegistry = active): boolean {
  return featureCleared(reg, "ai-generated-text");
}

export const BLOCKED_STATUS = 451;

/** 止めたときの応答。何を止めたか・なぜか・どこで確かめられるかを書く */
export function blockedResponse(d: Decision): Response {
  return new Response(
    JSON.stringify({
      error: "unavailable-for-legal-reasons",
      message: "この公開面は、データの許諾または法的確認が済むまで停止しています。蓄積済みのデータは消していません。",
      path: d.path,
      surface: d.label,
      reasons: d.reasons,
      missingSources: d.missing,
      registry: "/api/compliance",
      policy: "/legal/",
    }),
    {
      status: BLOCKED_STATUS,
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
        "Access-Control-Allow-Origin": "*",
        Link: '</api/compliance>; rel="blocked-by"',
      },
    },
  );
}

/** /api/compliance の中身。台帳と、公開面ごとの現在の判定 */
export function compliancePayload(reg: RightsRegistry = active) {
  return {
    schema: "qaiz.compliance/1",
    purpose: "general-information-curation-and-descriptive-market-research",
    investmentAdvice: false,
    legalCertification: false,
    policy: reg.policy,
    registryUpdatedAt: reg.updatedAt,
    howToClear: reg.howToClear,
    summary: {
      sources: reg.sources.length,
      cleared: reg.sources.filter(sourceCleared).length,
      blocked: reg.sources.filter((s) => s.licenseStatus === "blocked").length,
      unverified: reg.sources.filter((s) => s.licenseStatus === "unverified").length,
      surfacesOpen: SURFACES.filter((s) => decide(s.path, "publish", reg).allowed).map((s) => s.path),
    },
    features: Object.fromEntries(Object.entries(reg.features).map(([id, f]) => [id, { status: f.status }])),
    collectors: Object.fromEntries(
      (Object.keys(COLLECTORS) as Collector[]).map((k) => [k, { allowed: collectorAllowed(k, reg), sources: COLLECTORS[k] }]),
    ),
    surfaces: SURFACES.map((s) => {
      const d = decide(s.path, "publish", reg);
      const m = decide(s.path, "mcp", reg);
      return { path: s.path, label: s.label, sources: s.sources, advisory: !!s.advisory, aiText: !!s.aiText, open: d.allowed, mcp: m.allowed, reasons: d.reasons };
    }),
    sources: reg.sources.map((s) => ({
      id: s.id, name: s.name, category: s.category, usedFor: s.usedFor, licenseStatus: s.licenseStatus,
      automatedAccess: s.automatedAccess, commercialUse: s.commercialUse, redistribution: s.redistribution,
      mcpDistribution: s.mcpDistribution, attributionRequired: s.attributionRequired, attribution: s.attribution,
      reviewedAt: s.reviewedAt,
      effective: { collect: sourceAllows(s, "collect"), publish: sourceAllows(s, "publish"), mcp: sourceAllows(s, "mcp") },
    })),
  };
}
