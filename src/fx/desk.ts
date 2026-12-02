import { httpGet } from "../datasources/http.ts";
import { parseFeed } from "../datasources/rss.ts";
import { fetchWorldFeed } from "../integration.ts";
import { kvGet, kvMget, kvMput, kvPut, kvPutIfAbsent, loadMeta, loadSeries } from "../storage.ts";
import type { Env, NewsItem, Series } from "../types.ts";
import {
  CODES, CURRENCIES, DAY, FACTORS, HORIZONS, attribution, dateKey, dateMillis, isCurrency,
  newsReaction, pairHistory, pairStats, parseFixes, strength,
} from "./model.ts";
import type { Currency, Fix, Horizon, Macro } from "./model.ts";

const ROOT = "fx:v1:";
const MARKET = ROOT + "market";
const SPOT = ROOT + "spot:";
const NEWS = ROOT + "news:";
const SLOT = 3 * 60 * 60 * 1000;
const SOURCE = "https://api.frankfurter.dev/v1";
const STORAGE_DAYS = 1096;
const DISPLAY_DAYS = 365;
const FIT_DAYS = 430;
const NEWS_LOOKBACK = 4;
const FX_REGIMES: Partial<Record<Currency, string>> = {
  SGD: "MASは貿易加重の名目実効為替レート（S$NEER）を政策運営の中心に据えます。QAIZの等ウェイト強弱とは比重が異なります。",
  HKD: "香港の米ドル連動制度を考慮してください。自由変動通貨の比較バスケットからは除外しています。",
  CNY: "表示はオンショア人民元（CNY）です。オフショア人民元（CNH）との乖離は含みません。",
  MYR: "BNMの政策、対中貿易、商品市況を個別に確認できます。原油係数はブレント先物に対する推定値です。",
};
const OFFICIAL = [
  { code: "USD", source: "Federal Reserve", url: "https://www.federalreserve.gov/feeds/press_monetary.xml" },
  { code: "EUR", source: "ECB MID", url: "https://mid.ecb.europa.eu/rss/mid.xml" },
  { code: "JPY", source: "日本銀行", url: "https://www.boj.or.jp/en/rss/whatsnew.xml" },
] as const;

type Market = {
  firstDate: string | null; lastDate: string | null; fetchedAt: string | null;
  attemptedAt: string; upstream: "ok" | "unavailable"; error: string | null;
};
const TOPICS = {
  "金融政策": /\b(?:interest rates?|policy rates?|monetary|central bank|rate cut|rate hike|rates? decision|fomc|op[rR])\b|利上げ|利下げ|政策金利|金融政策|中銀|中央銀行/i,
  "物価・景気": /\b(?:inflation|cpi|gdp|jobs|payrolls|unemployment|growth|pmi|budget|debt)\b|物価|雇用|景気|インフレ|財政/i,
  "貿易・地政学": /\b(?:trade|tariffs?|sanctions?|exports?|imports?|elections?|conflict|ceasefire|war|military|diplomacy|security pact)\b|関税|制裁|選挙|貿易|軍事|停戦|衝突/i,
  "原油・商品": /\b(?:oil|opec|brent|commodity|commodities|palm oil|natural gas|energy)\b|原油|資源|エネルギー/i,
  "為替・介入": /\b(?:foreign exchange|forex|fx intervention|currency intervention|ringgit|yen|renminbi|currency|currencies|exchange rates?)\b|為替|円安|円高|介入/i,
} as const;
type Topic = keyof typeof TOPICS;
export type Headline = {
  title: string; url: string; source: string; publishedAt: string;
  observedAt: string; currencies: Currency[]; topics: Topic[];
  origin: "official" | "rss" | "world";
};
type Brief = {
  observedAt: string; world: string; qaizNews: number; officialOk: number;
  officialTotal: number; headlines: Headline[];
};

function iso(time: string | null | undefined): string | null {
  const date = time ? Date.parse(time) : NaN;
  return Number.isFinite(date) ? new Date(date).toISOString() : null;
}

function monthKeys(from: string, to: string) {
  const keys: string[] = [];
  const d = new Date(from.slice(0, 7) + "-01T00:00:00Z");
  while (dateKey(d.getTime()).slice(0, 7) <= to.slice(0, 7)) {
    keys.push(SPOT + dateKey(d.getTime()).slice(0, 7));
    d.setUTCMonth(d.getUTCMonth() + 1);
  }
  return keys;
}
const uniqueFixes = (fixes: Fix[]) => [...new Map(fixes.map(fix => [fix.date, fix])).values()]
  .sort((a, b) => a.date.localeCompare(b.date));

async function harvestMarket(env: Env, now: number) {
  const prev = await kvGet<Market>(env, MARKET);
  if (prev && now - Date.parse(prev.attemptedAt) < 2 * 60 * 60 * 1000) return;
  const today = dateKey(now);
  const lowerBound = now - STORAGE_DAYS * DAY;
  const start = dateKey(prev?.lastDate ? Math.max(lowerBound, Math.min(now - 14 * DAY, dateMillis(prev.lastDate) - DAY)) : lowerBound);
  const url = new URL(SOURCE + "/" + start + ".." + today);
  url.searchParams.set("base", "EUR");
  url.searchParams.set("symbols", CODES.filter(x => x !== "EUR").join(","));
  const attemptedAt = new Date(now).toISOString();
  let fixes: Fix[] = [];
  let error = "参照レートを取得できません";
  try {
    const res = await httpGet(url.toString(), { timeoutMs: 8000 });
    if (!res?.ok) error = "参照レート HTTP " + (res?.status ?? "timeout");
    else {
      const body = await res.text();
      if (body.length <= 768_000) fixes = parseFixes(JSON.parse(body), start, today);
      error = "参照レートの形式・カバレッジを確認できません";
    }
  } catch { /* Store the failure alongside the last successful fetch. */ }

  if (fixes.length === 0 || (!prev?.lastDate && fixes.length < 500)) {
    await kvPut(env, MARKET, {
      firstDate: prev?.firstDate ?? null, lastDate: prev?.lastDate ?? null,
      fetchedAt: prev?.fetchedAt ?? null, attemptedAt, upstream: "unavailable", error,
    } satisfies Market);
    return;
  }

  const received = fixes.at(-1)!.date;
  if (prev?.lastDate && received < prev.lastDate) {
    await kvPut(env, MARKET, { ...prev, attemptedAt, upstream: "unavailable", error: "新規取得が保存済みレートより古い" } satisfies Market);
    return;
  }
  const recentKeys = monthKeys(fixes[0].date, received);
  const existing = prev?.lastDate ? await kvMget<Fix[]>(env, recentKeys) : {};
  const partition: Record<string, Fix[]> = {};
  for (const fix of fixes) (partition[SPOT + fix.date.slice(0, 7)] ??= []).push(fix);
  const updates = Object.fromEntries(Object.entries(partition).map(([key, rows]) => {
    // Keep previous fields if the provider temporarily omits a currency, instead of
    // turning a partial release into a historical revision. Full rows supersede older fixes.
    const byDate = new Map((existing[key] ?? []).map(row => [row.date, row]));
    for (const row of rows) {
      const old = byDate.get(row.date);
      if (!old || Object.keys(row.rates).length >= Object.keys(old.rates).length &&
          Object.keys(old.rates).every(code => code in row.rates)) byDate.set(row.date, row);
    }
    return [key, uniqueFixes([...byDate.values()])];
  }));
  await kvMput(env, {
    ...updates,
    [MARKET]: {
      firstDate: prev?.firstDate ?? fixes[0].date, lastDate: received,
      fetchedAt: new Date().toISOString(), attemptedAt, upstream: "ok", error: null,
    } satisfies Market,
  });
}

function headline(raw: NewsItem, now: number, origin: Headline["origin"], direct?: Currency, feedUrl?: string): Headline | null {
  const title = raw.title.replace(/\s+/g, " ").trim().slice(0, 250);
  const publishedAt = iso(raw.pubDate);
  if (!title || !publishedAt || Date.parse(publishedAt) > now || Date.parse(publishedAt) < now - 6 * DAY || !raw.link) return null;
  let url: URL;
  try { url = new URL(raw.link, feedUrl); } catch { return null; }
  if (url.protocol !== "https:" || url.username || url.password) return null;
  url.hash = "";
  for (const key of [...url.searchParams.keys()]) if (/^utm_|^fbclid$|^gclid$/i.test(key)) url.searchParams.delete(key);
  const topics = (Object.entries(TOPICS) as [Topic, RegExp][]).filter(([, rx]) => rx.test(title)).map(([tag]) => tag);
  if (topics.length === 0) return null;
  const currencies = CODES.filter(code => code === direct || CURRENCIES[code][1].test(title));
  return { title, url: url.toString(), source: raw.source.slice(0, 80), publishedAt,
    observedAt: new Date(now).toISOString(), currencies, topics, origin };
}

export function deduplicateHeadlines(items: Headline[]) {
  const titles = new Set<string>(), urls = new Set<string>();
  return items.filter(item => {
    const key = item.title.normalize("NFKC").toLowerCase();
    if (titles.has(key) || urls.has(item.url)) return false;
    titles.add(key); urls.add(item.url);
    return true;
  });
}
function newsKey(slot: number) { return NEWS + new Date(slot).toISOString().slice(0, 13); }
async function officialHeadlines(feed: typeof OFFICIAL[number]) {
  try {
    const response = await httpGet(feed.url, { timeoutMs: 5000 });
    if (!response?.ok) return null;
    const xml = await response.text();
    if (xml.length > 768_000 || !/<(?:rss|feed|rdf:RDF)\b/i.test(xml)) return null;
    return parseFeed(xml, feed.source, 45);
  } catch { return null; }
}

async function harvestNews(env: Env, scheduledAt: number) {
  const key = newsKey(Math.floor(scheduledAt / SLOT) * SLOT);
  if (await kvGet<Brief>(env, key)) return;
  // Three additional official feeds, one existing world feed, and one cached QAIZ metadata read.
  // Await releases sequentially to stay within the concurrent connection limit of the shared cron.
  const [world, meta] = await Promise.all([
    fetchWorldFeed(env.UNDERCURRENT_INTELLIGENCE_URL),
    loadMeta(env).catch(() => null),
  ]);
  const official = [];
  let officialOk = 0;
  for (const feed of OFFICIAL) {
    const items = await officialHeadlines(feed);
    if (items) officialOk++;
    official.push(...(items ?? []).map(raw => ({ raw, feed })));
  }
  const now = Date.now();
  const headlines: Headline[] = [];
  function add(raw: NewsItem, origin: Headline["origin"], direct?: Currency, feedUrl?: string) {
    const parsed = headline(raw, now, origin, direct, feedUrl);
    if (parsed) headlines.push(parsed);
  }
  for (const { raw, feed } of official) add(raw, "official", feed.code, feed.url);
  for (const raw of meta?.news ?? []) add(raw, "rss");
  if (world.status === "ok" || world.status === "stale") {
    for (const event of world.events) {
      if (Date.parse(event.availableAt) > now) continue;
      for (const item of event.evidence) {
        add({ title: item.title, link: item.url, source: item.source, pubDate: item.at ?? "" }, "world");
      }
    }
  }
  // Reserve room for each matched region, including when a headline also mentions USD.
  const ordered = deduplicateHeadlines(headlines).sort((a, b) => b.publishedAt.localeCompare(a.publishedAt));
  const counts = new Map<string, number>();
  const limited = ordered.filter(item => {
    const groups = item.currencies.length ? item.currencies : ["global"];
    const open = groups.filter(group => (counts.get(group) ?? 0) < 4);
    for (const group of open) counts.set(group, (counts.get(group) ?? 0) + 1);
    return open.length > 0;
  }).slice(0, 42);
  await kvPutIfAbsent(env, key, {
    observedAt: new Date(now).toISOString(), world: world.status, qaizNews: meta?.news?.length ?? 0,
    officialOk, officialTotal: OFFICIAL.length, headlines: limited,
  } satisfies Brief);
}

export async function captureFX(env: Env, time = Date.now()) {
  const results = await Promise.allSettled([harvestMarket(env, time), harvestNews(env, time)]);
  for (const result of results) if (result.status === "rejected") console.error("FX capture", result.reason);
}

export function parseFXQuery(url: URL, now: number) {
  const base = (url.searchParams.get("base") ?? "USD").toUpperCase();
  const quote = (url.searchParams.get("quote") ?? "MYR").toUpperCase();
  const session = Number(url.searchParams.get("horizon") ?? 5);
  const asOf = url.searchParams.get("date") ?? dateKey(now);
  const t = dateMillis(asOf);
  if (!isCurrency(base) || !isCurrency(quote) || base === quote) throw new RangeError("invalid currency pair");
  if (!HORIZONS.some(n => n === session)) throw new RangeError("invalid horizon");
  if (!Number.isFinite(t) || asOf > dateKey(now) || asOf < dateKey(now - STORAGE_DAYS * DAY)) {
    throw new RangeError("invalid historical date");
  }
  return { base, quote, asOf, horizon: session as Horizon, cutoff: Math.min(now, t + DAY - 1) };
}
type Query = ReturnType<typeof parseFXQuery>;

function asMacro(series: Record<string, Series>, cutoff: string) {
  const matrices = FACTORS.map(({ symbol }) => {
    const bars = (series[symbol]?.bars ?? []).flatMap(bar => {
      if (!Number.isFinite(bar.c) || !Number.isFinite(bar.t) || bar.t <= 0 || bar.t > 4e9) return [];
      const date = dateKey(bar.t * 1000);
      return date < cutoff ? [[date, bar.c] as const] : [];
    });
    return new Map(bars);
  });
  const macro: Macro = [matrices[0], matrices[1], matrices[2]];
  const coverage = FACTORS.map((factor, i) => ({
    ...factor, vendor: series[factor.symbol]?.source ?? null,
    fetchedAt: series[factor.symbol]?.fetchedAt ?? null, observations: macro[i].size,
    latestDate: [...macro[i].keys()].sort().at(-1) ?? null,
  }));
  return { macro, coverage };
}

export function visibleNews(briefs: Brief[], pair: Pick<Query, "base" | "quote" | "cutoff">) {
  const snapshots = briefs.filter(s => Date.parse(s.observedAt) <= pair.cutoff)
    .sort((a, b) => a.observedAt.localeCompare(b.observedAt));
  const begin = pair.cutoff - NEWS_LOOKBACK * DAY;
  const records = deduplicateHeadlines(snapshots.flatMap(edition => edition.headlines).filter(item =>
    Date.parse(item.publishedAt) > begin && Date.parse(item.publishedAt) <= pair.cutoff &&
    Date.parse(item.observedAt) <= pair.cutoff));
  const top = (code: Currency) => records.filter(item => item.currencies.includes(code))
    .sort((a, b) => b.publishedAt.localeCompare(a.publishedAt)).slice(0, 12);
  const last = snapshots.at(-1);
  return {
    archiveDepthDays: NEWS_LOOKBACK, snapshots: snapshots.length, latestAt: last?.observedAt ?? null,
    inputs: last ? { world: last.world, qaizNews: last.qaizNews, officialOk: last.officialOk, officialTotal: last.officialTotal } : null,
    base: top(pair.base), quote: top(pair.quote),
    global: records.filter(item => item.currencies.length !== 1 && item.topics.includes("貿易・地政学"))
      .sort((a, b) => b.publishedAt.localeCompare(a.publishedAt)).slice(0, 8),
  };
}

export async function fxDesk(env: Env, query: Query, now: number) {
  const from = dateKey(dateMillis(query.asOf) - FIT_DAYS * DAY);
  const latestSlot = Math.floor(query.cutoff / SLOT) * SLOT;
  const newsKeys = Array.from({ length: NEWS_LOOKBACK * 8 + 1 }, (_, i) => newsKey(latestSlot - i * SLOT));
  const [prices, news, factors] = await Promise.all([
    kvMget<Market | Fix[]>(env, [MARKET, ...monthKeys(from, query.asOf)]),
    kvMget<Brief>(env, newsKeys),
    loadSeries(env, FACTORS.map(({ symbol }) => symbol)),
  ]);
  const market = prices[MARKET] as Market | undefined;
  const fixes = uniqueFixes(Object.values(prices).flatMap(rows => Array.isArray(rows) ? rows : []))
    .filter(fix => fix.date <= query.asOf);
  const asOf = fixes.at(-1)?.date ?? null;
  const { macro, coverage } = asMacro(factors, asOf ?? query.asOf);
  const { base, quote, horizon } = query;
  const matching = visibleNews(Object.values(news), query);
  const reactionFixes = fixes.slice(-12);
  const withReaction = (items: Headline[]) => items.map(item => ({
    ...item, reaction: newsReaction(reactionFixes, Date.parse(item.publishedAt), base, quote),
  }));
  return {
    schema: "qaiz.fx/1", requestedDate: query.asOf, asOf,
    coverage: {
      firstDate: market?.firstDate ? [market.firstDate, dateKey(now - STORAGE_DAYS * DAY)].sort().at(-1) : null,
      lastDate: market?.lastDate ?? null,
      fetchedAt: market?.fetchedAt ?? null, attemptedAt: market?.attemptedAt ?? null,
      upstream: market?.upstream ?? "pending", error: market?.error ?? null,
      stale: market?.lastDate ? now - dateMillis(market.lastDate) > 5 * DAY : null,
      source: "ECB参考レート / Frankfurter v1",
      url: "https://www.ecb.europa.eu/stats/policy_and_exchange_rates/euro_reference_exchange_rates/html/index.en.html",
      factors: coverage, cutoff: new Date(query.cutoff).toISOString(),
    },
    legs: { base, quote, horizon, baseNote: FX_REGIMES[base] ?? null, quoteNote: FX_REGIMES[quote] ?? null },
    ranking: strength(fixes),
    pair: pairStats(fixes, base, quote),
    history: pairHistory(fixes.filter(row => dateMillis(row.date) >= dateMillis(query.asOf) - DISPLAY_DAYS * DAY), base, quote, 265),
    attribution: attribution(fixes, base, quote, macro, horizon),
    news: {
      ...matching, base: withReaction(matching.base), quote: withReaction(matching.quote),
      global: withReaction(matching.global),
    },
  };
}
