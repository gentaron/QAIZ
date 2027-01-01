/**
 * 株と経済の即答。会社の決算 (SEC EDGAR) と、各国の公的統計 (FRB・BLS・ECB・世界銀行)。
 *
 * - 使うのは、商用利用と再配布を許すと発行元が明記している公的データだけ。株価は扱わない
 *   (許諾が明確で無料の出所が見つかっていないため。docs/economy.md)
 * - 統計は 3 時間ごとの cron で取り置き、質問が来たときは読むだけにする。発行元が遅い日も答えは速い
 * - 取れなかった部品は、前回の値を観測日つきで残す。無い値は null。0 や推定で埋めない
 * - 前年比などの計算は QAIZ がしたもの。行の中でそう書く。順位・点数・予測・売買の示唆は作らない
 */
import snapshot from "../../configs/bls_snapshot.json" with { type: "json" };
import type { Env } from "../types.ts";
import { kvGet, kvMget, kvPut } from "../storage.ts";
import { decide } from "../compliance/rights.ts";
import { fetchEcbReference } from "../market/ecb-reference.ts";

export const ECONOMY_PREFIX = "/api/economy/";
export type PartId = "us-rates" | "us-labor" | "euro" | "world" | "companies";
export const PARTS: readonly PartId[] = ["us-rates", "us-labor", "euro", "world", "companies"];

/** 発行元が求める表示。画面と 1 行回答の両方で使う */
export const CREDIT = {
  sec: "出典 SEC EDGAR",
  fed: "出典 FRB H.15",
  bls: "出典 BLS",
  ecb: "出典 ECB statistics (ECBのサイトで無料で見られる)",
  world: "出典 The World Bank: World Development Indicators (CC BY 4.0)",
} as const;
/** BLS が表示を求める文。何件あっても 1 回だけ付ける */
export const BLS_NOTE = "BLS.gov cannot vouch for the data or analyses derived from these data after the data have been retrieved from BLS.gov.";
export const PAGE = {
  rates: "https://www.federalreserve.gov/releases/h15/",
  prices: "https://www.bls.gov/cpi/",
  jobs: "https://www.bls.gov/ces/",
  fx: "https://www.ecb.europa.eu/stats/policy_and_exchange_rates/euro_reference_exchange_rates/html/index.en.html",
  ecb: "https://www.ecb.europa.eu/stats/policy_and_exchange_rates/key_ecb_interest_rates/html/index.en.html",
} as const;

// 発行元が求める名乗り (SEC は名乗りの無い自動取得を断る)
const UA = "Hyper Red Cloud Labs QAIZ (+https://minaeureka.fyi/legal/contact)";
const MAX_CHARS = 2_000_000;

export class NoData extends Error {}

async function open(url: string, ms: number, init: RequestInit = {}): Promise<string> {
  const res = await fetch(url, { ...init, headers: { "User-Agent": UA, ...init.headers }, signal: AbortSignal.timeout(ms) });
  if (res.status === 404) throw new NoData("見つからない");
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const text = await res.text();
  if (text.length > MAX_CHARS) throw new Error("応答が大きすぎる");
  return text;
}

const num = (v: unknown): number | null => {
  const n = typeof v === "number" ? v : typeof v === "string" && /^-?\d+(?:\.\d+)?$/.test(v.trim()) ? Number(v) : NaN;
  return Number.isFinite(n) ? n : null;
};
/** 変化率 (%)。元が 0 以下なら率に意味が無いので null */
export const change = (now: number | null, before: number | null): number | null =>
  now === null || before === null || before <= 0 ? null : (now / before - 1) * 100;

/* ---------- FRB H.15 (米国債の利回り) ---------- */

const H15 = "https://www.federalreserve.gov/datadownload/Output.aspx?rel=H15&series=bf17364827e38702b42a58cf8eaa3f78&lastobs=10&from=&to=&filetype=csv&label=include&layout=seriescolumn&type=package";
const TENORS: Record<string, string> = { RIFLGFCM03_N: "3か月", RIFLGFCY02_N: "2年", RIFLGFCY05_N: "5年", RIFLGFCY10_N: "10年", RIFLGFCY30_N: "30年" };

export interface Rates { on: string; previousOn: string | null; yields: { tenor: string; value: number | null; previous: number | null }[] }
export function parseH15(csv: string): Rates {
  const rows = csv.replace(/^\uFEFF/, "").split(/\r?\n/).map((l) => l.split(",").map((c) => c.replace(/^"|"$/g, "").trim()));
  const head = rows.find((r) => r[0] === "Time Period");
  if (!head) throw new Error("H.15 の形が違う");
  const at = Object.entries(TENORS).map(([id, tenor]) => ({ tenor, i: head.findIndex((h) => h.replace(/\.B$/, "") === id) }));
  if (at.some((c) => c.i < 0)) throw new Error("H.15 の列が無い");
  // 休場日は全部 ND。その日は観測として数えない
  const days = rows.filter((r) => /^\d{4}-\d{2}-\d{2}$/.test(r[0]) && at.some((c) => num(r[c.i]) !== null)).sort((a, b) => b[0].localeCompare(a[0]));
  if (!days.length) throw new Error("H.15 に値が無い");
  const [now, before] = days;
  return { on: now[0], previousOn: before?.[0] ?? null, yields: at.map((c) => ({ tenor: c.tenor, value: num(now[c.i]), previous: before ? num(before[c.i]) : null })) };
}

/* ---------- BLS (米国の物価と雇用) ---------- */

export const BLS = { cpi: "CUUR0000SA0", core: "CUUR0000SA0L1E", unemployment: "LNS14000000", payrolls: "CES0000000001", wage: "CES0500000003" } as const;
type BlsId = keyof typeof BLS;
export interface Monthly { month: string; value: number; previous: number | null; yearAgo: number | null; preliminary: boolean }
export type Labor = Record<BlsId, Monthly | null>;

const shift = (month: string, by: number) => {
  const [y, m] = month.split("-").map(Number), t = y * 12 + m - 1 + by;
  return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, "0")}`;
};
export function parseBls(body: any): Labor {
  if (body?.status !== "REQUEST_SUCCEEDED" || !Array.isArray(body.Results?.series)) throw new Error(`BLS: ${String(body?.message?.[0] ?? body?.status).slice(0, 120)}`);
  const out = {} as Labor;
  for (const [key, id] of Object.entries(BLS) as [BlsId, string][]) {
    const data: any[] = body.Results.series.find((s: any) => s.seriesID === id)?.data ?? [];
    const by = new Map<string, any>();
    for (const d of data) if (/^M(0[1-9]|1[0-2])$/.test(d.period) && num(d.value) !== null) by.set(`${d.year}-${d.period.slice(1)}`, d);
    const month = [...by.keys()].sort().at(-1);
    const at = (m: string) => num(by.get(m)?.value);
    out[key] = month ? { month, value: at(month)!, previous: at(shift(month, -1)), yearAgo: at(shift(month, -12)), preliminary: (by.get(month).footnotes ?? []).some((f: any) => f?.code === "P") } : null;
  }
  if (Object.values(out).every((v) => v === null)) throw new Error("BLS に値が無い");
  return out;
}

/* ---------- ECB (ユーロの参考為替と政策金利) ---------- */

export interface Euro { on: string; rates: Record<string, { value: number; on: string; previousOn: string | null; change: number | null }>; deposit: { value: number; on: string } | null }
const DFR = "https://data-api.ecb.europa.eu/service/data/FM/D.U2.EUR.4F.KR.DFR.LEV?format=csvdata&detail=dataonly&lastNObservations=1";
export function parseDeposit(csv: string): { value: number; on: string } {
  const [head, row] = csv.trim().split(/\r?\n/).map((l) => l.split(","));
  const value = num(row?.[head.indexOf("OBS_VALUE")]), on = row?.[head.indexOf("TIME_PERIOD")] ?? "";
  if (value === null || !/^\d{4}-\d{2}-\d{2}$/.test(on)) throw new Error("ECB の形が違う");
  return { value, on };
}

/* ---------- 世界銀行 (国ごとの年次) ---------- */

export const COUNTRIES: Record<string, string> = { US: "アメリカ", JP: "日本", CN: "中国", DE: "ドイツ", GB: "イギリス", IN: "インド", KR: "韓国", MY: "マレーシア" };
const WDI = { growth: "NY.GDP.MKTP.KD.ZG", inflation: "FP.CPI.TOTL.ZG", unemployment: "SL.UEM.TOTL.ZS", gdp: "NY.GDP.MKTP.CD" } as const;
type WdiId = keyof typeof WDI;
export type World = Record<string, Record<WdiId, { year: string; value: number } | null>>;
export function parseWorld(body: any): World {
  if (!Array.isArray(body?.[1])) throw new Error("世界銀行の形が違う");
  const out: World = Object.fromEntries(Object.keys(COUNTRIES).map((c) => [c, { growth: null, inflation: null, unemployment: null, gdp: null }]));
  for (const r of body[1]) {
    const key = (Object.keys(WDI) as WdiId[]).find((k) => WDI[k] === r?.indicator?.id), country = out[r?.country?.id];
    const value = num(r?.value);
    if (!key || !country || value === null || !/^\d{4}$/.test(r.date)) continue;
    if (!country[key] || r.date > country[key]!.year) country[key] = { year: r.date, value };
  }
  if (Object.values(out).every((c) => Object.values(c).every((v) => v === null))) throw new Error("世界銀行に値が無い");
  return out;
}

/* ---------- SEC EDGAR (会社の決算と届出) ---------- */

export const TICKER = /^[A-Z][A-Z0-9]{0,5}(?:-[A-Z]{1,2})?$/;
/** 画面に並べる会社。よく知られた会社を英字順に置いただけで、順位でも推奨でもない */
export const SHOWN = ["AAPL", "AMZN", "AVGO", "COST", "GOOGL", "JPM", "KO", "META", "MSFT", "NFLX", "NVDA", "TSLA", "V", "WMT"] as const;

interface Fact { start?: string; end: string; val: number; form: string; filed: string; accn: string }
export interface Period { start: string; end: string; form: string; filed: string; revenue: number | null; revenueBefore: number | null; income: number; /** 非支配持分を含む純利益しか届け出ていない会社 */ incomeAll?: true; incomeBefore: number | null; eps: number | null; epsBefore: number | null }
export interface Company { ticker: string; cik: string; name: string; annual: Period | null; quarter: Period | null; filings: { form: string; filed: string }[] | null; url: string; retrievedAt: string }

const days = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 86_400_000);
const near = (a: string, b: string, within: number) => Math.abs(days(a, b)) <= within;
/** 同じ期間が何度も届く (翌年の届出に前年の数字が再び載る)。最後に届け出た値を採る */
function pick(facts: Fact[], start: string, end: string, slack = 0): Fact | null {
  return facts.filter((f) => f.start && near(f.start, start, slack) && near(f.end, end, slack)).sort((a, b) => b.filed.localeCompare(a.filed) || b.end.localeCompare(a.end))[0] ?? null;
}
const yearBack = (d: string) => `${Number(d.slice(0, 4)) - 1}${d.slice(4) === "-02-29" ? "-02-28" : d.slice(4)}`;

export function buildPeriod(kind: "annual" | "quarter", income: Fact[], revenue: Fact[][], eps: Fact[]): Period | null {
  const [lo, hi] = kind === "annual" ? [350, 380] : [80, 100];
  // 四半期の届出には「直近 12 か月」を載せる会社がある。通期は年次の届出からだけ採る
  const fits = income.filter((f) => f.start && (kind === "quarter" || !f.form.startsWith("10-Q")) && days(f.start, f.end) >= lo && days(f.start, f.end) <= hi);
  const last = fits.sort((a, b) => b.end.localeCompare(a.end) || b.filed.localeCompare(a.filed))[0];
  if (!last?.start) return null;
  const { start, end } = last;
  const then = (facts: Fact[]) => pick(facts, yearBack(start), yearBack(end), 8)?.val ?? null;
  // 売上は会社によって項目名が違う。その期の値がある項目を選び、前年も同じ項目から取る
  const sales = revenue.find((r) => pick(r, start, end)) ?? [];
  return { start, end, form: last.form, filed: last.filed, income: last.val, incomeBefore: then(income),
    revenue: pick(sales, start, end)?.val ?? null, revenueBefore: then(sales), eps: pick(eps, start, end)?.val ?? null, epsBefore: then(eps) };
}

/** 決算の届出だけ。同じ数字は株主総会の書類 (DEF 14A) にも載るが、それを決算とは書かない */
const REPORT = /^(?:10-K|10-KT|10-Q|20-F|40-F)(?:\/A)?$/;
/** これより古い期しか無ければ、最新とは言えないので出さない */
const MAX_AGE_DAYS = 550;
const CONCEPT = "https://data.sec.gov/api/xbrl/companyconcept/CIK";
async function concept(cik: string, name: string, unit: string): Promise<Fact[]> {
  try {
    const list = JSON.parse(await open(`${CONCEPT}${cik}/us-gaap/${name}.json`, 4_000)).units?.[unit];
    return Array.isArray(list) ? list.filter((f: any) => typeof f.val === "number" && typeof f.end === "string" && typeof f.filed === "string" && REPORT.test(f.form)) : [];
  } catch (e) { if (e instanceof NoData) return []; throw e; }
}
/** ティッカーから会社番号と名前を引く。一覧は大きいので、丸ごと読み解かずに 1 社ぶんだけ探す */
export function findCompany(list: string, ticker: string): { cik: string; name: string } | null {
  const at = list.indexOf(`"ticker":"${ticker}"`);
  const m = at < 0 ? null : /"cik_str":(\d{1,10}),$/.exec(list.slice(Math.max(0, at - 40), at));
  if (!m) return null;
  const title = /^"ticker":"[^"]+","title":"((?:[^"\\]|\\.)*)"/.exec(list.slice(at, at + 300));
  return { cik: m[1].padStart(10, "0"), name: title ? JSON.parse(`"${title[1]}"`) : ticker };
}
/** SEC は毎秒 10 回まで。1 社 6〜8 回なので、次の会社まで 0.9 秒あける */
const SEC_GAP_MS = 900;
let secFree = 0;
async function secTurn(): Promise<void> {
  const at = Math.max(Date.now(), secFree);
  secFree = at + SEC_GAP_MS;
  if (at > Date.now()) await new Promise((done) => setTimeout(done, at - Date.now()));
}
export async function loadCompany(ticker: string, now = new Date()): Promise<Company> {
  if (!TICKER.test(ticker)) throw new NoData("ティッカーの形が違う");
  await secTurn();
  // cf: 一覧はエッジに 1 日置く。銘柄ごとに SEC へ取りに行かない
  const list = await open("https://www.sec.gov/files/company_tickers.json", 5_000, { cf: { cacheTtl: 86_400, cacheEverything: true } } as RequestInit);
  const found = findCompany(list, ticker);
  if (!found) throw new NoData("SEC の一覧に無いティッカー");
  const { cik } = found;
  const [head, income, contract, total, eps] = await Promise.all([
    // 届出の多い銀行は一覧が数 MB になる。読めなくても決算は出し、届出は「取れなかった」と書く
    open(`https://data.sec.gov/submissions/CIK${cik}.json`, 4_000).then(JSON.parse).catch(() => null),
    concept(cik, "NetIncomeLoss", "USD"),
    concept(cik, "RevenueFromContractWithCustomerExcludingAssessedTax", "USD"),
    concept(cik, "Revenues", "USD"),
    concept(cik, "EarningsPerShareDiluted", "USD/shares"),
  ]);
  const fresh = (p: Period | null) => (p && days(p.end, now.toISOString().slice(0, 10)) <= MAX_AGE_DAYS ? p : null);
  const sales = [total, contract];
  const build = (facts: Fact[]) => {
    const year = fresh(buildPeriod("annual", facts, sales, eps)), q = fresh(buildPeriod("quarter", facts, sales, eps));
    // 通期のほうが新しければ、古い四半期は出さない
    return [year, year && q && q.end <= year.end ? null : q];
  };
  let used = income, all = false;
  let [annual, quarter] = build(used);
  // 項目名が違う会社だけ、もう 1 回ずつ聞く
  if (!annual && !quarter) { used = await concept(cik, "ProfitLoss", "USD"); all = true; [annual, quarter] = build(used); }
  if ([annual, quarter].some((p) => p && p.revenue === null)) { sales.push(await concept(cik, "RevenuesNetOfInterestExpense", "USD")); [annual, quarter] = build(used); }
  if (all) for (const p of [annual, quarter]) if (p) p.incomeAll = true;
  const r = head?.filings?.recent ?? {};
  const filings: NonNullable<Company["filings"]> = [];
  for (let i = 0; i < (r.form?.length ?? 0) && filings.length < 3; i++) {
    if (/^(?:10-K|10-Q|8-K|20-F|6-K|40-F)(?:\/A)?$/.test(r.form[i])) filings.push({ form: r.form[i], filed: String(r.filingDate[i]).slice(0, 10) });
  }
  return { ticker, cik, name: String(head?.name ?? found.name).replace(/[\s|<>]+/g, " ").slice(0, 80), annual, quarter, filings: head ? filings : null,
    url: `https://www.sec.gov/edgar/browse/?CIK=${Number(cik)}`, retrievedAt: now.toISOString() };
}

/* ---------- 取り置き ---------- */

export interface Part<T = any> { schema: "qaiz.economy/1"; part: PartId; retrievedAt: string; credit: string; data: T }
const key = (p: PartId) => `economy:v1:${p}`;
const CREDIT_OF: Record<PartId, string> = { "us-rates": CREDIT.fed, "us-labor": CREDIT.bls, euro: CREDIT.ecb, world: CREDIT.world, companies: CREDIT.sec };
const SLOW = 25_000;
/** 1 回の cron で更新する会社の数。1 社 6 回の取得で、サブリクエストの上限 (50) に収める */
const PER_RUN = 4;

async function load(part: PartId, old: Part | null, now: Date): Promise<unknown> {
  if (part === "us-rates") return parseH15(await open(H15, SLOW));
  if (part === "euro") {
    const [fx, deposit] = await Promise.all([fetchEcbReference(fetch, SLOW), open(DFR, SLOW).then(parseDeposit).catch(() => (old?.data as Euro | undefined)?.deposit ?? null)]);
    const rates: Euro["rates"] = {};
    for (const r of fx.rates) if (r.rate !== null && r.observedOn) rates[r.currency] = { value: r.rate, on: r.observedOn, previousOn: r.previousObservedOn, change: r.changePct };
    return { on: Object.values(rates).map((r) => r.on).sort().at(-1), rates, deposit } satisfies Partial<Euro>;
  }
  if (part === "world") {
    const y = now.getUTCFullYear();
    return parseWorld(JSON.parse(await open(`https://api.worldbank.org/v2/country/${Object.keys(COUNTRIES).join(";")}/indicator/${Object.values(WDI).join(";")}?source=2&format=json&date=${y - 4}:${y}&per_page=200`, SLOW)));
  }
  // 会社は 1 回に数社ずつ。まだ無い会社、次に古い会社の順
  const have = new Map(((old?.data as Company[] | undefined) ?? []).filter((c) => (SHOWN as readonly string[]).includes(c.ticker)).map((c) => [c.ticker, c]));
  const turn = [...SHOWN].sort((a, b) => (have.get(a)?.retrievedAt ?? "").localeCompare(have.get(b)?.retrievedAt ?? "")).slice(0, PER_RUN);
  let got = 0, why: unknown;
  for (const t of turn) try { have.set(t, await loadCompany(t, now)); got++; } catch (e) { why = e; }
  if (!got) throw why;
  return SHOWN.flatMap((t) => have.get(t) ?? []);
}

/**
 * Worker が取りに行く部品。BLS は入れない。鍵なしは接続元ごとに 1 日 25 回までで、Cloudflare の接続元は
 * 他人と共用なので、本番では取れなかった (2027-01-01)。GitHub Actions が毎日 1 回取り、数字が変わった日だけ
 * configs/bls_snapshot.json を更新して公開し直す (.github/workflows/bls-snapshot.yml)
 */
const COLLECTED = PARTS.filter((p) => p !== "us-labor");

/** 開いている部品だけを取り直す。1 つ失敗しても、ほかと前回の値は残る */
export async function captureEconomy(env: Env, now = new Date(), parts: readonly PartId[] = COLLECTED): Promise<Record<string, string>> {
  const report: Record<string, string> = {};
  await Promise.all(parts.filter((p) => decide(ECONOMY_PREFIX + p).allowed).map(async (part) => {
    try {
      const data = await load(part, await kvGet<Part>(env, key(part)), now);
      await kvPut(env, key(part), { schema: "qaiz.economy/1", part, retrievedAt: now.toISOString(), credit: CREDIT_OF[part], data } satisfies Part);
      report[part] = "ok";
    } catch (e) { report[part] = (e as Error).message; console.error("economy", part, report[part]); }
  }));
  return report;
}
/** 公開した直後や会社を足した直後に、3 時間待たずに穴を埋める。揃っていれば何もしない */
export async function fillEconomy(env: Env, now = new Date()): Promise<void> {
  const got = await kvMget<Part>(env, COLLECTED.map(key));
  const missing = COLLECTED.filter((p) => !got[key(p)] || (p === "companies" && got[key(p)].data.length < SHOWN.length));
  if (missing.length) await captureEconomy(env, now, missing);
}
export const readPart = async (env: Env, part: PartId): Promise<Part | null> => part === "us-labor"
  ? { schema: "qaiz.economy/1", part, retrievedAt: snapshot.retrievedAt, credit: CREDIT.bls, data: snapshot.data }
  : kvGet<Part>(env, key(part));

/* ---------- 1 行にする ---------- */

const join = (...xs: (string | null | false | undefined)[]) => xs.filter(Boolean).join(" | ");
const fixed = (v: number | null, d: number, unit = "") => (v === null ? "不明" : v.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d }) + unit);
const signed = (v: number | null, d: number, unit = "") => (v === null ? "不明" : (v > 0 ? "+" : "") + fixed(v, d, unit));
/** 億ドル。1 億に届かないものは万ドル */
export const dollars = (v: number | null): string => v === null ? "不明" : Math.abs(v) >= 1e8 ? fixed(v / 1e8, Math.abs(v) >= 1e11 ? 0 : 1, "億ドル") : fixed(v / 1e4, 0, "万ドル");
const diff = (a: number | null, b: number | null) => (a === null || b === null ? null : a - b);
/** 利益の前年比。前年が赤字だと率に意味が無いので、赤字と書く */
const yoy = (now: number | null, before: number | null) => before !== null && before <= 0 ? "(前年は赤字)" : now === null || before === null ? "" : `(前年比 ${signed(change(now, before), 1, "%")})`;

const periodText = (label: string, p: Period) => `${label} ${p.end}まで (${p.form}、${p.filed} 提出): 売上 ${p.revenue === null ? "標準の項目に無い" : dollars(p.revenue) + yoy(p.revenue, p.revenueBefore)}、純利益${p.incomeAll ? "(非支配持分を含む)" : ""} ${dollars(p.income)}${yoy(p.income, p.incomeBefore)}${p.eps === null ? "" : `、希薄化後EPS ${fixed(p.eps, 2)}ドル`}`;
export function stockLine(c: Company): string {
  return join(`stock:${c.ticker} ${c.name}`, c.quarter && periodText("四半期", c.quarter), c.annual ? periodText("通期", c.annual) : !c.quarter && "新しい決算の数字は取れない (米国基準の 10-K・10-Q だけを読む)",
    c.filings ? c.filings.length > 0 && `最近の届出 ${c.filings.map((f) => `${f.form} ${f.filed}`).join("、")}` : "最近の届出は取れなかった", c.url, `${CREDIT.sec}。前年比は計算。株価は扱わない`);
}
export function ratesLine(d: Rates): string {
  const y = (t: string) => d.yields.find((x) => x.tenor === t)!;
  const ten = y("10年"), two = y("2年");
  return join(`us:rates 米国債利回り ${d.on}: ${d.yields.map((x) => `${x.tenor} ${fixed(x.value, 2, "%")}`).join("、")}`,
    `10年は前営業日から ${signed(diff(ten.value, ten.previous), 2)}、10年−2年 ${signed(diff(ten.value, two.value), 2)} (差は計算)`, PAGE.rates, CREDIT.fed);
}
const monthly = (name: string, m: Monthly | null, text: (m: Monthly) => string) => `${name} ${m ? `${text(m)} (${m.month}${m.preliminary ? "、速報" : ""})` : "不明"}`;
export function pricesLine(d: Labor): string {
  const y = (m: Monthly) => `前年比 ${signed(change(m.value, m.yearAgo), 1, "%")}`;
  return join(`us:prices 米消費者物価: ${monthly("総合", d.cpi, y)}、${monthly("食品とエネルギーを除く", d.core, y)}`, "季節調整なしの指数から計算", PAGE.prices, CREDIT.bls);
}
export function jobsLine(d: Labor): string {
  return join(`us:jobs 米雇用: ${monthly("失業率", d.unemployment, (m) => `${fixed(m.value, 1, "%")}、前月 ${fixed(m.previous, 1, "%")}`)}、${monthly("雇用者数", d.payrolls, (m) => { const x = diff(m.value, m.previous); return `前月比 ${x === null ? "不明" : signed(x / 10, 1, "万人")}`; })}、${monthly("平均時給", d.wage, (m) => `前年比 ${signed(change(m.value, m.yearAgo), 1, "%")}`)}`,
    "前月比と前年比は計算", PAGE.jobs, CREDIT.bls);
}
export function euroLine(d: Euro): string {
  return join(`eu:rates ECB政策金利 (預金ファシリティ) ${d.deposit ? `${fixed(d.deposit.value, 2, "%")} (${d.deposit.on})` : "不明"}`, PAGE.ecb, CREDIT.ecb);
}
/** ユーロ経由の掛け算。ECB が公表しているのは 1 ユーロあたりの値だけ */
export function cross(d: Euro, base: string, quote: string): { value: number; on: string; change: number | null } | null {
  const one = { value: 1, on: "", previousOn: "", change: 0 };
  const b = base === "EUR" ? one : d.rates[base], q = quote === "EUR" ? one : d.rates[quote];
  if (!b || !q || base === quote) return null;
  // 日付の違う値どうしを割らない
  if (b.on && q.on && b.on !== q.on) return null;
  const same = !b.previousOn || !q.previousOn || b.previousOn === q.previousOn;
  return { value: q.value / b.value, on: b.on || q.on, change: same && b.change !== null && q.change !== null ? ((1 + q.change / 100) / (1 + b.change / 100) - 1) * 100 : null };
}
export function fxLine(d: Euro, pair: string): string {
  const base = pair.slice(0, 3), quote = pair.slice(3), r = cross(d, base, quote);
  if (!r) return join(`fx:${pair} 扱っていない組み合わせ (使えるのは ${["EUR", ...Object.keys(d.rates)].join("・")})`);
  return join(`fx:${pair} 1 ${base} = ${fixed(r.value, r.value >= 20 ? 2 : 4)} ${quote} (${r.on} の参考値)`, `前回の公表から ${signed(r.change, 2, "%")}`,
    base === "EUR" ? "変化率は計算" : "ユーロあたりの公表値から計算", "取引用の値ではない", PAGE.fx, CREDIT.ecb);
}
export function countryLine(d: World, code: string): string {
  const c = d[code], one = (name: string, v: { year: string; value: number } | null, f: (n: number) => string) => `${name} ${v ? `${f(v.value)} (${v.year})` : "不明"}`;
  const pct = (n: number) => fixed(n, 1, "%");
  return join(`country:${code} ${COUNTRIES[code]}: ${one("実質成長率", c.growth, pct)}、${one("物価上昇率", c.inflation, pct)}、${one("失業率", c.unemployment, pct)}、${one("GDP", c.gdp, (n) => fixed(n / 1e12, 2, "兆ドル"))}`,
    "年次の統計", `https://data.worldbank.org/country/${code.toLowerCase()}`, CREDIT.world);
}

/* ---------- 聞き方 ---------- */

export type Ask = { kind: "stock"; id: string } | { kind: "part"; part: PartId; line: (d: any) => string };
export const ECONOMY_ITEM = /^(stock|us|eu|fx|country):/i;
/** "stock:AAPL" "us:prices" "fx:USDJPY" "country:JP"。読めないものは推測せずに断る */
export function parseAsk(raw: string): Ask {
  const [kind, rest] = [raw.slice(0, raw.indexOf(":")).toLowerCase(), raw.slice(raw.indexOf(":") + 1).trim()];
  if (kind === "stock") {
    const id = rest.toUpperCase().replace(".", "-");
    if (!TICKER.test(id)) throw new Error("米国のティッカーで書く (例 stock:AAPL)");
    return { kind, id };
  }
  if (kind === "fx") {
    const pair = rest.toUpperCase().replace(/[/_-]/g, "");
    if (!/^[A-Z]{6}$/.test(pair)) throw new Error("通貨を 2 つ書く (例 fx:USDJPY)");
    return { kind: "part", part: "euro", line: (d) => fxLine(d, pair) };
  }
  if (kind === "country") {
    const code = rest.toUpperCase();
    if (!Object.hasOwn(COUNTRIES, code)) throw new Error(`扱う国は ${Object.keys(COUNTRIES).join("・")}`);
    return { kind: "part", part: "world", line: (d) => countryLine(d, code) };
  }
  const fixedAsk: Record<string, Ask> = {
    "us:rates": { kind: "part", part: "us-rates", line: ratesLine }, "us:prices": { kind: "part", part: "us-labor", line: pricesLine },
    "us:jobs": { kind: "part", part: "us-labor", line: jobsLine }, "eu:rates": { kind: "part", part: "euro", line: euroLine },
  };
  const ask = fixedAsk[`${kind}:${rest.toLowerCase()}`];
  if (!ask) throw new Error("使えるのは us:rates・us:prices・us:jobs・eu:rates");
  return ask;
}
