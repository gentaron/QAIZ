import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Script } from "node:vm";

const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");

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
