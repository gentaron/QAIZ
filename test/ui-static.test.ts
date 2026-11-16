import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Script } from "node:vm";

const html: string = readFileSync("public/index.html", "utf8");

test("dashboard inline scripts remain syntactically valid", () => {
  const scripts = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)];
  assert.ok(scripts.length >= 2, "expected theme bootstrap and dashboard script");
  for (const [i, item] of scripts.entries()) {
    assert.doesNotThrow(() => new Script(item[1], { filename: `qaiz-inline-${i}.js` }));
  }
});

test("UI does not claim a direction for rule-based news or treat coverage as freshness", () => {
  assert.match(html, /話題・方向未判定/);
  assert.match(html, /見出し集計 \(方向未判定\)/);
  assert.match(html, /ユニバース \(収録数\)/);
  assert.match(html, /価格データの状態/);
  assert.match(html, /構成銘柄が 5 以上/);
});

test("negative PE values are not presented as a bargain in the leader table", () => {
  assert.match(html, /function comparablePE\(v\)/);
  assert.match(html, /予想PER", f: comparablePE/);
  assert.match(html, /赤字等/);
});

test("overview: rolling 7-day calendar is rendered, refreshed, and sources linked", () => {
  assert.match(html, /c\.weekAhead \|\|/);
  assert.match(html, /今後7日間の注目予定/);
  assert.match(html, /登録されたイベントはありません/);
  assert.match(html, /CALENDAR_REFRESH_MS = 15 \* 60 \* 1000/);
  assert.match(html, /visibilitychange/);
  assert.match(html, /e\.sourceUrl/);
  assert.doesNotMatch(html, /if \(compact\) rows = c\.nextFocus/);
});
