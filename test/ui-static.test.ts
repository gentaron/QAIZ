import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Script } from "node:vm";

const html: string = readFileSync("legacy/public/index.html", "utf8");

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

test("UI: HTML の空欄表示 (DASH) をエスケープして文字として出さない (ZERO-016)", () => {
  const html = readFileSync(import.meta.dirname + "/../legacy/public/index.html", "utf8");
  // esc(x || DASH) は、x が空のとき <span class="muted">—</span> を文字列として画面と TXT に出す
  const bad = html.match(/esc\([^()]*\bDASH\b[^()]*\)/g) ?? [];
  assert.deepEqual(bad, [], bad.join("\n"));
});

test("UI: シャード番号は概況と品質で同じ数え方 (1 始まり / 全数) で出す (ZERO-017)", () => {
  const html = readFileSync(import.meta.dirname + "/../legacy/public/index.html", "utf8");
  assert.match(html, /\$\{m\.shard \+ 1\} \/ \$\{m\.shards\}/);
  assert.match(html, /\$\{d\.lastRun\.shard \+ 1\} \/ \$\{d\.schedule\.shards\}/);
  assert.doesNotMatch(html, /シャード \$\{d\.lastRun\.shard\} \//, "0 始まりの生の番号をそのまま出している");
});

test("UI: 旧形式の品質データ (anomalyTotal が無い) を新形式として黙って表示しない (ZERO-005)", () => {
  const html = readFileSync(import.meta.dirname + "/../legacy/public/index.html", "utf8");
  assert.match(html, /!\("anomalyTotal" in q\) \? `<div class="banner warn"/);
});
