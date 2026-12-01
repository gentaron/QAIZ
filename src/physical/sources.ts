import { httpGet } from "../datasources/http.ts";

/**
 * 現実世界のデータ源との接続 (取得と、応答の検査)。
 *
 * ここにあるのは **2026-11-13 に実物の応答を取って形を確かめたもの** だけ。
 * その応答は test/fixtures/physical/ に残してあり、パーサはそれで検査している。
 * 形を確かめていないデータ源は registry.ts に候補として載せるだけで、コードは書かない
 * (CLAUDE.md「推測で実装しない」)。
 *
 * パーサの約束:
 *  - 期待した項目が無い・型が違う応答は **例外にする**。それらしい値で埋めない。
 *    API が黙って形を変えたとき、0 や空配列で通すと「活動が無かった」に化ける。
 *  - 欠測の印 (NASA POWER の -999 など) は null にする。0 ではない。
 *  - 取得できなかったことと、値が 0 だったことを区別する。
 */

export class SourceShapeError extends Error {
  constructor(source: string, detail: string) {
    super(`${source}: 応答の形が想定と違う — ${detail}`);
    this.name = "SourceShapeError";
  }
}

/** 日次の観測 1 点。v が null なら「その日は欠測」 */
export interface DailyPoint {
  /** 観測が指す日 (データ源の暦日) */
  d: string;
  v: number | null;
}

export interface SeriesBatch {
  /** 系列 ID (例: pw.chk.chokepoint1.n_total) */
  id: string;
  points: DailyPoint[];
}

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null;
const fin = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);
const DATE = /^\d{4}-\d{2}-\d{2}$/;

async function getJson(source: string, url: string, timeoutMs = 20000): Promise<unknown> {
  const res = await httpGet(url, { timeoutMs });
  if (!res) throw new Error(`${source}: 取得できない (タイムアウトまたは接続失敗)`);
  if (!res.ok) throw new Error(`${source}: HTTP ${res.status}`);
  try {
    return await res.json();
  } catch {
    throw new SourceShapeError(source, "JSON として読めない");
  }
}

/* ================================================================== */
/* IMF PortWatch — 海峡・運河の通航、港の寄港 (AIS 由来、日次)          */
/* ================================================================== */

const PW_BASE = "https://services9.arcgis.com/weJ1QsnbMYJlCHdG/arcgis/rest/services";

/** 通航の指標。値は「その日に通過した隻数」 */
export const CHOKEPOINT_METRICS = ["n_total", "n_tanker", "n_container"] as const;
/** 寄港の指標。portcalls は隻数、import/export は推定取扱量 (トン) */
export const PORT_METRICS = ["portcalls", "import", "export"] as const;

function arcgisRows(source: string, body: unknown): Record<string, unknown>[] {
  if (!isObj(body)) throw new SourceShapeError(source, "オブジェクトでない");
  if (isObj(body.error)) {
    throw new SourceShapeError(source, `API がエラーを返した: ${String(body.error.message ?? "").slice(0, 80)}`);
  }
  if (!Array.isArray(body.features)) throw new SourceShapeError(source, "features が無い");
  return body.features.map((f) => {
    if (!isObj(f) || !isObj(f.attributes)) throw new SourceShapeError(source, "attributes が無い行がある");
    return f.attributes;
  });
}

/**
 * ArcGIS の応答 → 系列。ArcGIS は条件に合う行が無ければ features: [] を返す (これは正常)。
 * @param prefix 系列 ID の接頭辞 (pw.chk / pw.port)
 */
export function parsePortWatch(
  body: unknown,
  prefix: string,
  metrics: readonly string[]
): { series: SeriesBatch[]; rows: number; oldest: string | null } {
  const source = `portwatch(${prefix})`;
  const rows = arcgisRows(source, body);
  const map = new Map<string, DailyPoint[]>();
  let oldest: string | null = null;
  for (const a of rows) {
    const d = a.date;
    const id = a.portid;
    if (typeof d !== "string" || !DATE.test(d)) throw new SourceShapeError(source, `date が日付でない: ${String(d)}`);
    if (typeof id !== "string" || !/^[a-z]+\d+$/.test(id)) throw new SourceShapeError(source, `portid が想定外: ${String(id)}`);
    if (oldest === null || d < oldest) oldest = d;
    for (const m of metrics) {
      if (!(m in a)) throw new SourceShapeError(source, `列 ${m} が無い`);
      const v = a[m];
      const key = `${prefix}.${id}.${m}`;
      const list = map.get(key) ?? [];
      // 列はあるが値が null の日は欠測として残す (0 隻とは区別する)
      list.push({ d, v: fin(v) ? v : null });
      map.set(key, list);
    }
  }
  return {
    series: [...map.entries()].map(([id, points]) => ({ id, points: points.sort((x, y) => x.d.localeCompare(y.d)) })),
    rows: rows.length,
    oldest,
  };
}

export interface PortWatchQuery {
  layer: "Daily_Chokepoints_Data" | "Daily_Ports_Data";
  ids: string[];
  metrics: readonly string[];
  /** この日以降 (含む) */
  from?: string;
  /** この日より前 (含まない)。過去へ遡る取得に使う */
  before?: string;
  /** 新しい順に取る (過去へ遡るとき) */
  newestFirst?: boolean;
}

/** 1 回の問い合わせは最大 1,000 行 (サービス側の上限。実測) */
export const PORTWATCH_MAX_ROWS = 1000;

export function portWatchUrl(q: PortWatchQuery): string {
  for (const id of q.ids) if (!/^[a-z]+\d+$/.test(id)) throw new Error(`不正な portid: ${id}`);
  for (const d of [q.from, q.before]) if (d && !DATE.test(d)) throw new Error(`不正な日付: ${d}`);
  const where = [
    `portid IN (${q.ids.map((i) => `'${i}'`).join(",")})`,
    ...(q.from ? [`date >= DATE '${q.from}'`] : []),
    ...(q.before ? [`date < DATE '${q.before}'`] : []),
  ].join(" AND ");
  const p = new URLSearchParams({
    where,
    outFields: ["date", "portid", ...q.metrics].join(","),
    orderByFields: `date ${q.newestFirst ? "DESC" : "ASC"}`,
    resultRecordCount: String(PORTWATCH_MAX_ROWS),
    returnGeometry: "false",
    f: "json",
  });
  return `${PW_BASE}/${q.layer}/FeatureServer/0/query?${p.toString()}`;
}

/**
 * ArcGIS が一時的に返す {"error":{"code":400,"message":"Invalid URL"}} か。
 * 2026-12-01 の実測で、同じ URL に 6 回問い合わせて 1 回だけこれが返った (URL は変わっていない)。
 * サービスの日次更新中に出ると見ている。URL の誤りなら毎回返るので、1 回だけ取り直せば区別できる。
 */
export function isTransientArcgisError(body: unknown): boolean {
  if (!isObj(body) || !isObj(body.error)) return false;
  return body.error.code === 400 && String(body.error.message ?? "") === "Invalid URL";
}

export async function fetchPortWatch(q: PortWatchQuery, prefix: string) {
  const source = `portwatch(${prefix})`;
  const url = portWatchUrl(q);
  let body = await getJson(source, url, 25000);
  if (isTransientArcgisError(body)) body = await getJson(source, url, 25000);
  return parsePortWatch(body, prefix, q.metrics);
}

/* ================================================================== */
/* NASA POWER — 地点の日射・気温 (日次)                                 */
/* ================================================================== */

/** 全天日射 / 晴天時日射 (kWh/m²/日) と気温 (℃) */
export const POWER_PARAMS = ["ALLSKY_SFC_SW_DWN", "CLRSKY_SFC_SW_DWN", "T2M"] as const;

export function powerUrl(lat: number, lon: number, start: string, end: string): string {
  const ymd = (d: string) => d.replace(/-/g, "");
  const p = new URLSearchParams({
    parameters: POWER_PARAMS.join(","),
    community: "RE",
    longitude: String(lon),
    latitude: String(lat),
    start: ymd(start),
    end: ymd(end),
    format: "JSON",
  });
  return `https://power.larc.nasa.gov/api/temporal/daily/point?${p.toString()}`;
}

/**
 * NASA POWER の応答 → 系列。欠測は header.fill_value (実測では -999) で来るので null にする。
 * 日射は観測から公開まで数日〜10 日ほど遅れる (実測: 9 日前までが欠測だった)。
 */
export function parsePower(body: unknown, siteId: string): SeriesBatch[] {
  const source = `nasa-power(${siteId})`;
  if (!isObj(body) || !isObj(body.properties) || !isObj(body.properties.parameter)) {
    throw new SourceShapeError(source, "properties.parameter が無い");
  }
  if (!isObj(body.header) || !fin(body.header.fill_value)) {
    throw new SourceShapeError(source, "header.fill_value が無い (欠測の印が分からない)");
  }
  const fill = body.header.fill_value;
  const params = body.properties.parameter;
  const out: SeriesBatch[] = [];
  for (const name of POWER_PARAMS) {
    const table = params[name];
    if (!isObj(table)) throw new SourceShapeError(source, `パラメータ ${name} が無い`);
    const points: DailyPoint[] = [];
    for (const [k, v] of Object.entries(table)) {
      if (!/^\d{8}$/.test(k)) throw new SourceShapeError(source, `日付キーが YYYYMMDD でない: ${k}`);
      if (!fin(v)) throw new SourceShapeError(source, `${name}[${k}] が数値でない`);
      points.push({ d: `${k.slice(0, 4)}-${k.slice(4, 6)}-${k.slice(6, 8)}`, v: v === fill ? null : v });
    }
    points.sort((a, b) => a.d.localeCompare(b.d));
    out.push({ id: `power.${siteId}.${name}`, points });
  }
  return out;
}

export async function fetchPower(siteId: string, lat: number, lon: number, start: string, end: string) {
  return parsePower(await getJson(`nasa-power(${siteId})`, powerUrl(lat, lon, start, end), 25000), siteId);
}

/* ================================================================== */
/* イベント: USGS 地震 / GDACS 災害アラート                             */
/* ================================================================== */

export interface PhysicalEvent {
  /** データ源の中で一意な ID */
  id: string;
  source: "usgs" | "gdacs";
  kind: "earthquake" | "cyclone" | "flood" | "other";
  /** 発生時刻 (ISO, UTC) */
  t: string;
  title: string;
  lat: number;
  lon: number;
  /** 地震はマグニチュード、熱帯低気圧は最大風速 (km/h)。分からなければ null */
  magnitude: number | null;
  /** データ源が付けた警戒度 (USGS PAGER: green/yellow/orange/red、GDACS: Orange/Red) */
  alert: string | null;
  /** 影響国 (ISO3)。データ源が付けていなければ空 */
  iso3: string[];
  url: string | null;
}

export function usgsUrl(sinceIso: string, minMagnitude = 6): string {
  const p = new URLSearchParams({
    format: "geojson",
    starttime: sinceIso,
    minmagnitude: String(minMagnitude),
    orderby: "time",
  });
  return `https://earthquake.usgs.gov/fdsnws/event/1/query?${p.toString()}`;
}

export function parseUsgs(body: unknown): PhysicalEvent[] {
  const source = "usgs";
  if (!isObj(body) || !Array.isArray(body.features)) throw new SourceShapeError(source, "features が無い");
  return body.features.map((f) => {
    if (!isObj(f) || typeof f.id !== "string" || !isObj(f.properties) || !isObj(f.geometry)) {
      throw new SourceShapeError(source, "feature の形が違う");
    }
    const p = f.properties;
    const c = f.geometry.coordinates;
    if (!fin(p.time)) throw new SourceShapeError(source, "properties.time が無い");
    if (!Array.isArray(c) || !fin(c[0]) || !fin(c[1])) throw new SourceShapeError(source, "座標が無い");
    return {
      id: `usgs:${f.id}`,
      source,
      kind: "earthquake",
      t: new Date(p.time).toISOString(),
      title: typeof p.title === "string" ? p.title : `M ${String(p.mag)}`,
      lat: c[1],
      lon: c[0],
      magnitude: fin(p.mag) ? p.mag : null,
      alert: typeof p.alert === "string" ? p.alert : null,
      iso3: [],
      url: typeof p.url === "string" ? p.url : null,
    } satisfies PhysicalEvent;
  });
}

export function gdacsUrl(from: string, to: string): string {
  // 区切りは ";" (実測。"," だと 1 種類しか返らない)
  return (
    "https://www.gdacs.org/gdacsapi/api/events/geteventlist/SEARCH" +
    `?eventlist=TC;EQ;FL&alertlevel=orange;red&fromDate=${from}&toDate=${to}`
  );
}

const GDACS_KIND: Record<string, PhysicalEvent["kind"]> = { TC: "cyclone", EQ: "earthquake", FL: "flood" };

export function parseGdacs(body: unknown): PhysicalEvent[] {
  const source = "gdacs";
  if (!isObj(body) || !Array.isArray(body.features)) throw new SourceShapeError(source, "features が無い");
  return body.features.map((f) => {
    if (!isObj(f) || !isObj(f.properties) || !isObj(f.geometry)) throw new SourceShapeError(source, "feature の形が違う");
    const p = f.properties;
    const c = f.geometry.coordinates;
    if (typeof p.eventtype !== "string" || !fin(p.eventid)) throw new SourceShapeError(source, "eventtype / eventid が無い");
    if (typeof p.fromdate !== "string") throw new SourceShapeError(source, "fromdate が無い");
    if (!Array.isArray(c) || !fin(c[0]) || !fin(c[1])) throw new SourceShapeError(source, "座標が無い");
    const t = Date.parse(`${p.fromdate}Z`);
    if (!Number.isFinite(t)) throw new SourceShapeError(source, `fromdate が時刻として読めない: ${p.fromdate}`);
    const sev = isObj(p.severitydata) && fin(p.severitydata.severity) ? p.severitydata.severity : null;
    const countries = Array.isArray(p.affectedcountries)
      ? p.affectedcountries.map((x) => (isObj(x) && typeof x.iso3 === "string" ? x.iso3 : "")).filter(Boolean)
      : [];
    const iso3 = countries.length > 0 ? countries : typeof p.iso3 === "string" && p.iso3 ? [p.iso3] : [];
    return {
      id: `gdacs:${p.eventtype}:${p.eventid}`,
      source,
      kind: GDACS_KIND[p.eventtype] ?? "other",
      t: new Date(t).toISOString(),
      title: typeof p.name === "string" ? p.name : `${p.eventtype} ${p.eventid}`,
      lat: c[1],
      lon: c[0],
      // 洪水は severity が 0 で来る (実測)。0 は「規模ゼロ」ではなく「付いていない」
      magnitude: sev !== null && sev > 0 ? sev : null,
      alert: typeof p.alertlevel === "string" ? p.alertlevel : null,
      iso3,
      url: isObj(p.url) && typeof p.url.report === "string" ? p.url.report : null,
    } satisfies PhysicalEvent;
  });
}

export async function fetchUsgs(sinceIso: string, minMagnitude = 6) {
  return parseUsgs(await getJson("usgs", usgsUrl(sinceIso, minMagnitude)));
}
export async function fetchGdacs(from: string, to: string) {
  return parseGdacs(await getJson("gdacs", gdacsUrl(from, to)));
}

/* ================================================================== */
/* NOAA SWPC — 惑星 Kp 指数 (地磁気活動、3 時間値)                      */
/* ================================================================== */

export const SWPC_KP_URL = "https://services.swpc.noaa.gov/products/noaa-planetary-k-index.json";

/** 3 時間値 → 日ごとの最大 Kp。その日の値が 1 つも無ければ点を作らない */
export function parseKp(body: unknown): SeriesBatch {
  const source = "swpc-kp";
  if (!Array.isArray(body)) throw new SourceShapeError(source, "配列でない");
  const byDay = new Map<string, number>();
  for (const row of body) {
    if (!isObj(row) || typeof row.time_tag !== "string") throw new SourceShapeError(source, "time_tag が無い行がある");
    if (!fin(row.Kp)) throw new SourceShapeError(source, "Kp が数値でない行がある");
    const d = row.time_tag.slice(0, 10);
    if (!DATE.test(d)) throw new SourceShapeError(source, `time_tag が日付で始まらない: ${row.time_tag}`);
    byDay.set(d, Math.max(byDay.get(d) ?? -Infinity, row.Kp));
  }
  return {
    id: "swpc.kp.daily_max",
    points: [...byDay.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([d, v]) => ({ d, v })),
  };
}

export async function fetchKp() {
  return parseKp(await getJson("swpc-kp", SWPC_KP_URL));
}
