import test from "node:test";
import assert from "node:assert/strict";
import { deduplicateNews } from "../src/datasources/rss.ts";

test("RSS: URL追跡パラメータ違いは一件にまとめる", () => {
  const news = deduplicateNews([
    { title: "A", source: "FeedA", link: "https://example.com/p?utm_source=a", pubDate: "Wed, 18 Nov 2026 09:00:00 GMT" },
    { title: "Same story title", source: "FeedB", link: "https://example.com/p?utm_source=b", pubDate: "Wed, 18 Nov 2026 10:00:00 GMT" },
  ]);
  assert.equal(news.length, 1);
  assert.equal(news[0].title, "Same story title", "most recently published version wins");
});

test("RSS: 先頭80文字が同じでも異なる事件は保持する", () => {
  const prefix = "A long publisher boilerplate headline that covers recurring market conditions and ";
  const news = deduplicateNews([
    { title: prefix + "May", source: "A", link: "https://example.com/may", pubDate: "2026-11-18T02:00:00Z" },
    { title: prefix + "June", source: "B", link: "https://example.com/june", pubDate: "2026-11-18T01:00:00Z" },
  ]);
  assert.equal(news.length, 2);
  assert.match(news[0].title, /May$/);
});

test("RSS: 同じタイトルの転載を排除し無効日時は最後に並ぶ", () => {
  const news = deduplicateNews([
    { title: "Bank policy decision", source: "A", link: "https://a.example/x", pubDate: "" },
    { title: "Bank policy decision", source: "B", link: "https://b.example/y", pubDate: "2026-11-18T00:00:00Z" },
    { title: "Another story", source: "C", link: "https://c.example/z", pubDate: "" },
  ]);
  assert.equal(news.length, 2);
  assert.equal(news[0].source, "B");
});
