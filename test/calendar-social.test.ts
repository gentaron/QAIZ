import test from "node:test";
import assert from "node:assert/strict";
import { buildCalendar, eventInstant } from "../src/calendar.ts";
import { parseSocialFeed, SOCIAL_FEEDS } from "../src/datasources/social.ts";

test("予定: JST の時刻を UTC に直す。24:00 は翌日 0 時、時刻不明は null (0 時を捏造しない)", () => {
  assert.equal(eventInstant({ date: "2026-11-18", time: "06:20" }), "2026-11-17T21:20:00.000Z");
  assert.equal(eventInstant({ date: "2026-11-17", time: "24:00" }), "2026-11-17T15:00:00.000Z");
  assert.equal(eventInstant({ date: "2026-11-20", time: null }), null);
});

test("予定: 過去と未来を分け、登録範囲を超えたら incomplete を立てる", () => {
  const now = Date.parse("2026-11-15T11:00:00Z"); // JST 20:00
  const c = buildCalendar(now, 10, 3);
  assert.ok(c.schedule.length > 0);
  assert.ok(c.schedule.every((e) => e.date >= c.window.from && e.date <= c.window.until));
  const nvda = c.schedule.find((e) => e.symbols?.includes("NVDA"));
  assert.equal(nvda?.status, "upcoming");
  assert.ok(c.schedule.filter((e) => e.date === "2026-11-13").every((e) => e.status === "past"));
  // 11/25 まで見せるが、登録は 11/20 まで → 「予定が無い」ではなく「未登録」
  assert.equal(c.coverage.incomplete, true);
  // 天文イベントは別の配列で返し、経済予定に混ぜない
  assert.ok(c.sky.some((e) => e.kind === "moon"));
  assert.ok(c.schedule.every((e) => !("kind" in e) || e.kind !== "moon"));
});

/*
 * 以下のサンプルは各形式の公開仕様に沿って手で書いた合成データで、実物の応答ではない。
 * 実物は scripts/probe-social.ts で test/fixtures/social/ に保存してから突き合わせる。
 */
const MASTODON_LIKE = `<?xml version="1.0"?><rss version="2.0"><channel><title>#stocks</title>
<item><guid isPermaLink="true">https://mastodon.social/@a/1</guid><link>https://mastodon.social/@a/1</link>
<pubDate>Sun, 15 Nov 2026 10:00:00 +0000</pubDate><description>&lt;p&gt;Semis &amp;amp; memory are &lt;b&gt;ripping&lt;/b&gt;&lt;/p&gt;</description></item>
<item><link>https://mastodon.social/@b/2</link><pubDate>Sun, 15 Nov 2026 09:00:00 +0000</pubDate><description></description></item>
</channel></rss>`;

const ATOM_LIKE = `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom">
<entry><author><name>/u/someone</name></author><title>NVDA earnings next week</title>
<link href="https://www.reddit.com/r/stocks/comments/x"/><updated>2026-11-15T08:00:00+00:00</updated>
<content type="html">&lt;div&gt;submitted by someone&lt;/div&gt;</content></entry></feed>`;

test("SNS: Mastodon 形式 (title 無し・本文は description) を読み、HTML を落とす", () => {
  const posts = parseSocialFeed(MASTODON_LIKE, { id: "m", platform: "mastodon" });
  assert.equal(posts.length, 1, "本文が空の投稿は落とす");
  assert.equal(posts[0].text, "Semis & memory are ripping");
  assert.equal(posts[0].publishedAt, "2026-11-15T10:00:00.000Z");
});

test("SNS: Atom 形式 (Reddit) は題を本文に使い、作者と日時を読む", () => {
  const [p] = parseSocialFeed(ATOM_LIKE, { id: "r", platform: "reddit" });
  assert.equal(p.text, "NVDA earnings next week");
  assert.equal(p.author, "/u/someone");
  assert.equal(p.link, "https://www.reddit.com/r/stocks/comments/x");
});

test("SNS: 形の違う応答は 0 件になる (別の形に読み替えて埋めない)", () => {
  assert.deepEqual(parseSocialFeed("<html><body>Blocked</body></html>", { id: "x", platform: "reddit" }), []);
  assert.deepEqual(parseSocialFeed('{"items":[{"title":"json"}]}', { id: "x", platform: "reddit" }), []);
});

test("SNS: 実物を確認していないフィードは verified=false のまま (確認したら fixture と一緒に変える)", () => {
  for (const f of SOCIAL_FEEDS) assert.equal(f.verified, false, f.id);
});
