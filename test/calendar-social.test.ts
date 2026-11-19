import test from "node:test";
import assert from "node:assert/strict";
import { buildCalendar, eventInstant } from "../src/calendar.ts";
import { parseSocialFeed, deduplicateSocialPosts, SOCIAL_FEEDS } from "../src/datasources/social.ts";
import { execFileSync } from "node:child_process";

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
  // 2027年末まで公式日程の主要項目を登録しており、この時点の窓には期限が来ていない
  assert.equal(c.coverage.incomplete, false);
  assert.equal(c.coverage.partial, true);
  assert.ok(c.nextFocus.length > 0);
  assert.ok(c.nextFocus.every((e) => e.focus && e.status !== "past"));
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

test("予定: 11月19日以降の次の注目予定が絶えず、11/20 CPI と11/25 GDP/PCEが残る", () => {
  const c = buildCalendar(Date.parse("2026-11-19T07:00:00Z"), 45);
  assert.ok(c.schedule.some((e) => e.date === "2026-11-25" && e.title.includes("GDP")));
  assert.ok(c.schedule.some((e) => e.date === "2026-12-10" && e.title.includes("CPI")));
  assert.ok(c.nextFocus.some((e) => e.date === "2026-11-20" && e.title.includes("CPI")));
  assert.ok(c.nextFocus.some((e) => e.date === "2026-11-25"));
  assert.ok(c.nextFocus.every((e) => e.status !== "past"));
  assert.ok(c.schedule.some((e) => e.sourceUrl?.startsWith("https://www.bls.gov/")));
});

test("予定: 次の注目予定は画面の45日ウィンドウ外でも返す", () => {
  const c = buildCalendar(Date.parse("2027-02-13T04:00:00Z"), 1, 0);
  assert.ok(c.schedule.every((e) => e.date <= c.window.until));
  assert.ok(c.nextFocus.length > 0);
  assert.ok(c.nextFocus[0].date > c.window.until, "注目予定が短い表示窓で欠落した");
});

test("予定: 登録期間が終了すると、未登録を予定ゼロと混同しない", () => {
  const c = buildCalendar(Date.parse("2027-12-18T06:00:00Z"), 45);
  assert.equal(c.coverage.incomplete, true);
  assert.equal(c.coverage.needsReview, true);
  assert.equal(c.nextFocus.length, 0);
  assert.ok(c.coverage.remainingDays < 0);
});

test("予定: 2027年の米CPI・雇用統計・中銀の主要日程に出所がある", () => {
  const c = buildCalendar(Date.parse("2027-07-01T00:00:00Z"), 90);
  const focus = c.schedule.filter((e) => e.focus);
  assert.ok(focus.some((e) => e.title.includes("CPI")));
  assert.ok(focus.some((e) => e.title.includes("雇用統計")));
  assert.ok(focus.every((e) => e.sourceUrl?.startsWith("https://")));
  const nfp = focus.find((e) => e.date === "2027-07-02" && e.title.includes("雇用統計"));
  assert.equal(nfp?.time, "21:30", "夏時間は JST 21:30");
});

test("予定監査: 更新直後は正常、照合60日超と年末期限切れで注意喚起する", () => {
  const audit = (date: string) => JSON.parse(
    execFileSync("node", ["scripts/check-calendar-coverage.mjs", `--now=${date}`], { encoding: "utf8" })
  ) as {
    needsUpdate: boolean; reasons: string[]; focusEventsRemaining: number;
    coverageDays: number; nextFocus: string | null;
  };
  const fresh = audit("2026-11-19T04:00:00Z");
  assert.equal(fresh.needsUpdate, false);
  assert.ok(fresh.focusEventsRemaining > 30);
  assert.ok(fresh.nextFocus);
  const stale = audit("2027-01-20T04:00:00Z");
  assert.equal(stale.needsUpdate, true);
  assert.ok(stale.reasons.some((s) => s.includes("not been reviewed")));
  const expired = audit("2028-01-20T04:00:00Z");
  assert.equal(expired.needsUpdate, true);
  assert.equal(expired.nextFocus, null);
  assert.ok(expired.coverageDays < 0);
});

test("概況: 7×24時間だけを表示し、8日後の注目を混ぜない", () => {
  const c = buildCalendar(Date.parse("2026-11-17T00:00:00Z"), 1);
  assert.ok(c.weekAhead.length >= 5, "一週間の予定が取得できていない");
  assert.ok(c.weekAhead.some((e) => e.date === "2026-11-20" && e.focus));
  assert.ok(c.weekAhead.some((e) => !e.focus), "注目以外のイベントも含める");
  assert.ok(c.weekAhead.every((e) => e.date <= "2026-11-24"));
  assert.ok(!c.weekAhead.some((e) => e.date === "2026-11-25"));
  assert.equal(c.nextFocus.length, 5, "長期の次の5件APIは後方互換で残す");
  assert.ok(c.nextFocus.every((e) => e.focus && e.status !== "past"));
  assert.equal(c.week.focusCount, c.weekAhead.filter((e) => e.focus).length);
});

test("概況: 11月19日には11月25日のGDPとPCEが自動で入る", () => {
  const c = buildCalendar(Date.parse("2026-11-19T00:00:00Z"));
  assert.ok(c.weekAhead.some((e) => e.date === "2026-11-25" && e.title.includes("GDP")));
  assert.ok(c.weekAhead.some((e) => e.date === "2026-11-25" && e.title.includes("PCE")));
  assert.ok(!c.weekAhead.some((e) => e.date === "2026-11-17"));
});

test("概況: 発表済みは当日中でも一覧から消えるが、不明時刻は捏造しない", () => {
  const c = buildCalendar(Date.parse("2026-11-17T13:31:00Z")); // JST 22:31
  assert.ok(!c.weekAhead.some((e) => e.date === "2026-11-17" && e.time === "22:30"));
  assert.ok(c.weekAhead.some((e) => e.date === "2026-11-17" && e.time === "23:15"));
  const dateOnly = buildCalendar(Date.parse("2026-11-20T10:00:00Z"));
  assert.ok(!dateOnly.weekAhead.some((e) => e.date === "2026-11-20" && e.at));
  assert.ok(dateOnly.weekAhead.every((e) => e.at !== null || e.time === null));
});

test("概況: 登録終端後は無理に予測日程を追加しない", () => {
  const c = buildCalendar(Date.parse("2028-01-01T00:00:00Z"), 1);
  assert.equal(c.week.incomplete, true);
  assert.equal(c.weekAhead.length, 0);
  assert.equal(c.coverage.needsReview, true);
});


test("SNS: 同じURL・同じ本文が複数フィードに現れても1件で返す", () => {
  const make = (feed: string, link: string, text: string) => ({
    feed, platform: "mastodon" as const, text, link, author: null, publishedAt: "2026-11-19T00:00:00.000Z",
  });
  const unique = deduplicateSocialPosts([
    make("stocks", "https://mastodon.social/@a/1?utm_source=stocks", "NVIDIA results are published"),
    make("investing", "https://mastodon.social/@a/1?utm_source=investing", "NVIDIA results are published"),
    make("stocks", "https://nawitop.ru/a", "Automate savings on payday, not month-end. Details: https://nawitop.ru/go/1"),
    make("economics", "https://nawitop.ru/b", "Automate savings on payday, not month-end. Details: https://nawitop.ru/go/2"),
    make("stocks", "https://mastodon.social/@b/2", "A different post about rates"),
  ]);
  assert.equal(unique.length, 3);
  assert.equal(unique[0].feed, "stocks");
  assert.ok(unique.some((p) => p.text.includes("different post")));
});
