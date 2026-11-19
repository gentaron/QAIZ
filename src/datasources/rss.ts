import type { NewsItem } from "../types.ts";
import { RSS_FEEDS } from "../config/index.ts";
import { httpGet } from "./http.ts";
import type { FetchBudget } from "./http.ts";

/**
 * RSS/Atom 取り込み (キー不要・無料)。
 * Workers に DOMParser は無いので、正規表現ベースの軽量パーサで
 * <item>/<entry> の title / link / pubDate を抜く。
 */

function decodeEntities(s: string): string {
  return s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/<[^>]+>/g, "")
    .trim();
}

function extract(block: string, tag: string): string {
  const m = block.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`, "i"));
  return m ? decodeEntities(m[1]) : "";
}

export function parseFeed(xml: string, source: string, limit = 12): NewsItem[] {
  const items: NewsItem[] = [];
  const blocks = xml.match(/<(item|entry)[\s>][\s\S]*?<\/\1>/gi) ?? [];
  for (const block of blocks.slice(0, limit)) {
    const title = extract(block, "title");
    let link = extract(block, "link");
    if (!link) {
      const m = block.match(/<link[^>]*href="([^"]+)"/i);
      link = m ? m[1] : "";
    }
    const pubDate =
      extract(block, "pubDate") || extract(block, "published") || extract(block, "updated") ||
      extract(block, "dc:date");
    if (title) items.push({ title, link, pubDate, source });
  }
  return items;
}

/** Deduplicate syndicated articles by canonical URL or complete normalized title.
 * Preserve different headlines about the same event for evidence review.
 */
function canonicalNewsUrl(raw: string): string {
  try {
    const u = new URL(raw);
    if (!["http:", "https:"].includes(u.protocol)) return "";
    u.hash = "";
    for (const key of [...u.searchParams.keys()]) {
      if (/^utm_/i.test(key) || /^(?:fbclid|gclid|ref|campaign)$/i.test(key)) u.searchParams.delete(key);
    }
    u.searchParams.sort();
    return u.toString().replace(/\/$/, "");
  } catch { return ""; }
}
export function deduplicateNews(news: NewsItem[]): NewsItem[] {
  const seenUrls = new Set<string>();
  const seenTitles = new Set<string>();
  const sorted = [...news].sort((a, b) => {
    const at = Date.parse(a.pubDate), bt = Date.parse(b.pubDate);
    return (Number.isFinite(bt) ? bt : -Infinity) - (Number.isFinite(at) ? at : -Infinity);
  });
  const unique: NewsItem[] = [];
  for (const item of sorted) {
    const url = canonicalNewsUrl(item.link);
    const title = item.title.normalize("NFKC").toLocaleLowerCase()
      .replace(/\s+/g, " ").trim();
    if ((url && seenUrls.has(url)) || (title && seenTitles.has(title))) continue;
    if (url) seenUrls.add(url);
    if (title) seenTitles.add(title);
    unique.push(item);
  }
  return unique;
}

export async function fetchNews(
  budget: FetchBudget,
  perFeedLimit = 8
): Promise<NewsItem[]> {
  const feeds = RSS_FEEDS.filter(() => budget.take("rss"));
  const results = await Promise.allSettled(
    feeds.map(async (feed) => {
      const res = await httpGet(feed.url, { cacheTtl: 900, timeoutMs: 6000 });
      if (!res || !res.ok) return [] as NewsItem[];
      return parseFeed(await res.text(), feed.source, perFeedLimit);
    })
  );
  const news: NewsItem[] = [];
  for (const r of results) if (r.status === "fulfilled") news.push(...r.value);

  // URLパラメータ違い・転載と、正常に異なる見出しを区別する。
  return deduplicateNews(news);
}
