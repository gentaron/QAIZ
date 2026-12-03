import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { htmlFiles, inlineScripts, scriptHashes, withHashes } from "../scripts/update-csp.ts";

const root = import.meta.dirname + "/..";
const headers = readFileSync(root + "/public/_headers", "utf8");
const index = readFileSync(root + "/src/index.ts", "utf8");
const csp = /Content-Security-Policy: (.+)/.exec(headers)?.[1] ?? "";
const directive = (name: string) => csp.split(";").map((d) => d.trim()).find((d) => d.startsWith(name + " ")) ?? "";

test("静的アセット: 必須のセキュリティヘッダが全パスに付く", () => {
  assert.match(headers, /^\/\*$/m, "全パス (/*) に掛ける");
  for (const h of [
    "Content-Security-Policy:", "X-Content-Type-Options: nosniff", "X-Frame-Options: DENY",
    "Referrer-Policy:", "Permissions-Policy:", "Cross-Origin-Opener-Policy: same-origin", "Strict-Transport-Security:",
  ]) assert.ok(headers.includes(h), h);
});

test("CSP: スクリプトはインラインも eval も許さず、ハッシュで 1 本ずつ許す", () => {
  const script = directive("script-src");
  assert.ok(script.startsWith("script-src 'self'"));
  assert.ok(!script.includes("'unsafe-inline'") && !script.includes("'unsafe-eval'") && !script.includes("*"));
  assert.ok(!csp.includes("'unsafe-eval'"));
  assert.equal(directive("object-src"), "object-src 'none'");
  assert.equal(directive("frame-ancestors"), "frame-ancestors 'none'");
  assert.equal(directive("base-uri"), "base-uri 'self'");
  assert.equal(directive("connect-src"), "connect-src 'self'", "画面は同一オリジンの API しか呼ばない");
});

test("CSP: 配信するページにはインラインスクリプトが 1 本も無く、ハッシュも 0 本 (script-src 'self' だけ)", () => {
  const pages = htmlFiles(root + "/public");
  assert.ok(pages.length >= 5, "public/ のページ (サブディレクトリ含む) を全部見ている");
  for (const f of pages) assert.deepEqual(inlineScripts(readFileSync(f, "utf8")), [], f);
  assert.deepEqual(scriptHashes(root + "/public"), []);
  assert.equal(withHashes(headers, []), headers, "`node scripts/update-csp.ts` を実行する");
  assert.equal(directive("script-src"), "script-src 'self'");
  assert.equal(directive("style-src"), "style-src 'self'", "style 属性も使わない");
});

test("CSP: インラインスクリプトを足したら検査が落ちる (わざと壊した入力)", () => {
  const original = "console.log(1)";
  assert.deepEqual(inlineScripts(`<script src="/a.js"></script><script>${original} </script>`), [`${original} `]);
  const tampered = withHashes(headers, ["'sha256-AAAA'"]);
  assert.notEqual(tampered, headers);
  assert.match(tampered, /script-src 'self' 'sha256-AAAA';/);
});

test("画面のどこにもインラインのイベントハンドラ・javascript:・style 属性が無い (CSP で止まって壊れる)", () => {
  for (const f of htmlFiles(root + "/public")) {
    const html = readFileSync(f, "utf8");
    assert.doesNotMatch(html, /<[a-z][^>]*\son[a-z]+\s*=/i, f);
    assert.doesNotMatch(html, /href\s*=\s*["']?\s*javascript:/i, f);
    assert.doesNotMatch(html, /<[a-z][^>]*\sstyle\s*=/i, f);
  }
  // 画面のスクリプトは API の文字列を innerHTML に入れない
  const js = readFileSync(root + "/public/site.js", "utf8");
  assert.doesNotMatch(js, /innerHTML|outerHTML|insertAdjacentHTML|document\.write/);
});

test("Worker の応答 (API) にもセキュリティヘッダを付け、既存の値は上書きしない", () => {
  assert.match(index, /"X-Content-Type-Options": "nosniff"/);
  assert.match(index, /"X-Frame-Options": "DENY"/);
  assert.match(index, /const API_CSP = "default-src 'none'; frame-ancestors 'none'; base-uri 'none'"/);
  assert.match(index, /if \(!headers\.has\(k\)\) headers\.set\(k, v\)/);
  assert.match(index, /withServedBy\(await route\(request, guardEnv\(env\), ctx\), new URL\(request\.url\)\.pathname\.startsWith\("\/api\/"\)\)/);
});

test("リクエスト時に外部を取りに行くエンドポイントは、キャッシュの鍵に生のクエリを使わない", () => {
  // cached(request, ...) は ?x=乱数 で素通りできる。外部フェッチを伴う経路では禁止
  for (const p of ["/api/social", "/api/unified", "/api/frontier", "/api/almanac", "/api/calendar"]) {
    const at = index.indexOf(`if (path === "${p}")`);
    assert.ok(at > 0, p);
    const block = index.slice(at, index.indexOf("\n  }\n", at));
    assert.doesNotMatch(block, /cached\(request,/, `${p} が生のリクエストを鍵にしている`);
  }
  assert.doesNotMatch(index, /cached\(request,/, "生のリクエストを鍵にする cached() 呼び出しが残っていない");
});
