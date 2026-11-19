import { httpGet } from "./http.ts";

/**
 * SNS の公開フィード (RSS / Atom)。キー不要・無料のものだけ。
 *
 * 扱いの原則:
 *   - **表示するだけ。** センチメントにも見通しにも入れない。投稿は誰でも書けて、
 *     ボットや宣伝が混ざる。数を数えて指標にするには、まず偏りを測る必要がある
 *   - available_at = 取得した時刻 (fetchedAt)。投稿の pubDate はあくまで投稿者側の時刻
 *   - どのフィードが実際に取れたかを毎回そのまま返す。取れなかったものを黙って落とさない
 *   - verified=false のフィードは、実物の応答をまだ確認していない。形が想定と違えば
 *     0 件になり、status にそう出る (推測で別の形に読み替えない)
 *
 * 取得はリクエスト時。cron の予算 (FETCH_BUDGET) を食わないよう、価格の収集とは切り離す。
 * 応答は 15 分エッジにキャッシュされる。
 */

export interface SocialFeed {
  id: string;
  label: string;
  platform: "mastodon" | "reddit" | "bluesky";
  url: string;
  /** 実物の応答を test/fixtures/social/ に保存して確認済みか */
  verified: boolean;
}

export const SOCIAL_FEEDS: SocialFeed[] = [
  { id: "mastodon-stocks", label: "Mastodon #stocks", platform: "mastodon", url: "https://mastodon.social/tags/stocks.rss", verified: false },
  { id: "mastodon-investing", label: "Mastodon #investing", platform: "mastodon", url: "https://mastodon.social/tags/investing.rss", verified: false },
  { id: "mastodon-economics", label: "Mastodon #economics", platform: "mastodon", url: "https://mastodon.social/tags/economics.rss", verified: false },
  { id: "mastodon-kabu", label: "Mastodon #株", platform: "mastodon", url: "https://mastodon.social/tags/%E6%A0%AA.rss", verified: false },
  { id: "reddit-investing", label: "Reddit r/investing", platform: "reddit", url: "https://www.reddit.com/r/investing/.rss", verified: false },
  { id: "reddit-stocks", label: "Reddit r/stocks", platform: "reddit", url: "https://www.reddit.com/r/stocks/.rss", verified: false },
  { id: "reddit-economics", label: "Reddit r/Economics", platform: "reddit", url: "https://www.reddit.com/r/Economics/.rss", verified: false },
];

export interface SocialPost {
  feed: string;
  platform: SocialFeed["platform"];
  text: string;
  link: string;
  author: string | null;
  publishedAt: string | null;
}

function decode(s: string): string {
  return s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'").replace(/&nbsp;/g, " ").replace(/&#x27;/g, "'")
    .replace(/&amp;/g, "&");
}
/** HTML を素のテキストに。エスケープを外してからタグを落とす (二重エスケープの本文に対応) */
const plain = (s: string) => decode(decode(s)).replace(/<br\s*\/?>/gi, " ").replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();

function tag(block: string, name: string): string {
  const m = block.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, "i"));
  return m ? m[1] : "";
}

/**
 * RSS 2.0 (<item>) と Atom (<entry>) を読む。
 * Mastodon の RSS は <title> を持たず本文が <description> に入るので、
 * 本文は title → description → content → summary の順で最初に見つかったものを使う。
 */
export function parseSocialFeed(xml: string, feed: Pick<SocialFeed, "id" | "platform">, limit = 15): SocialPost[] {
  const blocks = xml.match(/<(item|entry)[\s>][\s\S]*?<\/\1>/gi) ?? [];
  const posts: SocialPost[] = [];
  for (const b of blocks.slice(0, limit)) {
    const body = plain(tag(b, "description") || tag(b, "content") || tag(b, "summary"));
    const title = plain(tag(b, "title"));
    // Reddit は title が投稿の題、content は定型の「submitted by」付き HTML。題を優先する
    const text = (title && feed.platform !== "mastodon" ? title : body || title).slice(0, 280);
    if (!text) continue;
    let link = plain(tag(b, "link"));
    if (!link) link = b.match(/<link[^>]*href="([^"]+)"/i)?.[1] ?? "";
    const author = plain(tag(tag(b, "author"), "name")) || plain(tag(b, "dc:creator")) || null;
    const published = plain(tag(b, "pubDate") || tag(b, "published") || tag(b, "updated"));
    const t = Date.parse(published);
    posts.push({ feed: feed.id, platform: feed.platform, text, link: decode(link), author, publishedAt: isFinite(t) ? new Date(t).toISOString() : null });
  }
  return posts;
}

/** Canonical identity for cross-feed deduplication. Only public HTTP(S) links count. */
function canonicalPostUrl(raw: string): string {
  try {
    const u = new URL(raw);
    if (!["http:", "https:"].includes(u.protocol)) return "";
    u.hash = "";
    for (const key of [...u.searchParams.keys()]) {
      if (/^utm_/i.test(key) || /^(?:fbclid|gclid|ref|source|campaign)$/i.test(key)) u.searchParams.delete(key);
    }
    u.searchParams.sort();
    return u.toString().replace(/\/$/, "");
  } catch { return ""; }
}

/**
 * Feeds often repeat a post for several hashtags; syndicated promotional posts
 * can also have the same text with different tracking URLs. Deduplicate for
 * display ONLY; the per-feed ingestion status still reports raw counts.
 */
export function deduplicateSocialPosts(posts: SocialPost[]): SocialPost[] {
  const urls = new Set<string>();
  const bodies = new Set<string>();
  const unique: SocialPost[] = [];
  for (const post of posts) {
    const url = canonicalPostUrl(post.link);
    const body = post.text.normalize("NFKC").toLowerCase()
      .replace(/https?:\/\/\S+/gi, " ").replace(/\s+/g, " ").trim();
    // Long promotional boilerplate sometimes varies only in the last CTA.
    const bodyKey = body.length >= 100 ? body.slice(0, 100) : body;
    if ((url && urls.has(url)) || (bodyKey && bodies.has(bodyKey))) continue;
    if (url) urls.add(url);
    if (bodyKey) bodies.add(bodyKey);
    unique.push(post);
  }
  return unique;
}

export interface FeedStatus { id: string; label: string; platform: string; verified: boolean; ok: boolean; httpStatus: number | null; count: number; note: string | null }

export async function fetchSocial(feeds = SOCIAL_FEEDS) {
  const fetchedAt = new Date().toISOString();
  const results = await Promise.all(feeds.map(async (f) => {
    const res = await httpGet(f.url, { cacheTtl: 900, timeoutMs: 6000, headers: { Accept: "application/rss+xml, application/atom+xml, application/xml;q=0.9, */*;q=0.5" } });
    if (!res) return { status: { id: f.id, label: f.label, platform: f.platform, verified: f.verified, ok: false, httpStatus: null, count: 0, note: "接続できなかった (タイムアウトか拒否)" }, posts: [] as SocialPost[] };
    if (!res.ok) return { status: { id: f.id, label: f.label, platform: f.platform, verified: f.verified, ok: false, httpStatus: res.status, count: 0, note: `HTTP ${res.status}` }, posts: [] };
    const posts = parseSocialFeed(await res.text(), f);
    return {
      status: { id: f.id, label: f.label, platform: f.platform, verified: f.verified, ok: posts.length > 0, httpStatus: res.status, count: posts.length, note: posts.length ? null : "応答はあったが投稿を読み取れなかった (形式が想定と違う可能性)" },
      posts,
    };
  }));
  const rawPosts = results.flatMap((r) => r.posts).sort((a, b) => (b.publishedAt ?? "").localeCompare(a.publishedAt ?? ""));
  const posts = deduplicateSocialPosts(rawPosts);
  return { fetchedAt, feeds: results.map((r) => r.status as FeedStatus), rawPostCount: rawPosts.length, duplicatePostCount: rawPosts.length - posts.length, posts };
}
