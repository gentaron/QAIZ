import test from "node:test";
import assert from "node:assert/strict";

import { authorizeRefresh, constantTimeEqual } from "../src/guard.ts";

const req = (auth?: string) =>
  new Request("https://qaiz.example/api/refresh", {
    method: "POST",
    headers: auth ? { Authorization: auth } : {},
  });

const TOKEN = "0123456789abcdef0123";

test("手動更新: トークン未設定なら無効 (既定で開けない)", () => {
  const r = authorizeRefresh(req("Bearer anything"), {});
  assert.equal(r.ok, false);
  assert.equal(!r.ok && r.status, 403);
});

test("手動更新: 短すぎるトークンは設定されていない扱い", () => {
  const r = authorizeRefresh(req("Bearer abc"), { REFRESH_TOKEN: "abc" });
  assert.equal(!r.ok && r.status, 403);
});

test("手動更新: ヘッダ無し・不一致は 401、一致で通る", () => {
  assert.equal(authorizeRefresh(req(), { REFRESH_TOKEN: TOKEN }).ok, false);
  const bad = authorizeRefresh(req(`Bearer ${TOKEN}x`), { REFRESH_TOKEN: TOKEN });
  assert.equal(!bad.ok && bad.status, 401);
  assert.equal(authorizeRefresh(req(`Bearer ${TOKEN}`), { REFRESH_TOKEN: TOKEN }).ok, true);
  assert.equal(authorizeRefresh(req(`bearer  ${TOKEN}`), { REFRESH_TOKEN: TOKEN }).ok, true);
});

test("定数時間比較: 長さ違い・1 文字違いを区別する", () => {
  assert.equal(constantTimeEqual("abc", "abc"), true);
  assert.equal(constantTimeEqual("abc", "abd"), false);
  assert.equal(constantTimeEqual("abc", "abcd"), false);
  assert.equal(constantTimeEqual("", ""), true);
});
