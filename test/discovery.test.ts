import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import worker from "../src/index.ts";
import { aiCatalog, serverCard } from "../src/discovery.ts";
import { PASS } from "../src/pay/pass.ts";

const O = "https://minaeureka.fyi";
const ctx = { waitUntil() {}, passThroughOnException() {} } as never;
// 保存領域に触れたら落ちる環境。案内は鍵も保存領域も使わない
const bare = new Proxy({}, { get: (_t, k) => { if (k === "STORE") throw new Error("触った"); return undefined; } }) as never;
const get = (path: string, method = "GET") => worker.fetch(new Request(O + path, { method }), bare, ctx) as Promise<Response>;

test("案内: 2 つの入口が同じ一覧を、鍵なしで正しい種類として返す", async () => {
  const a = await get("/.well-known/ai-catalog.json"), b = await get("/.well-known/ard.json");
  assert.equal(a.status, 200);
  assert.match(a.headers.get("Content-Type")!, /^application\/ai-catalog\+json/);
  assert.equal(a.headers.get("Access-Control-Allow-Origin"), "*");
  assert.equal(await a.text(), await b.text());
});

test("案内: 一覧は規格どおりで、指す先に名刺がある", async () => {
  const c = aiCatalog(O), e = c.entries[0];
  assert.equal(c.specVersion, "0.9");
  assert.match(e.identifier, /^urn:air:minaeureka\.fyi:[^:]+:mcp$/);
  assert.ok(e.representativeQueries.length >= 2 && e.representativeQueries.length <= 5);
  assert.ok(e.description.includes(`${PASS.calls} calls for 1 USDC`));
  const r = await get(new URL(e.url).pathname);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get("Content-Type"), e.type);
  assert.deepEqual(await r.json(), serverCard(O));
});

test("案内: 名刺は必須項目を満たし、鍵が要ることを伝える", () => {
  const c = serverCard(O);
  assert.match(c.name, /^[a-zA-Z0-9.-]+\/[a-zA-Z0-9._-]+$/);
  assert.ok(c.description.length <= 100, `${c.description.length} 文字`);
  assert.equal(c.remotes[0].url, `${O}/api/mcp`);
  assert.equal(c.remotes[0].headers[0].isRequired, true);
  assert.ok(c.remotes[0].supportedProtocolVersions.includes("2026-07-28"));
});

test("案内: 名刺を足しても MCP 本体は鍵なしで 401 のまま、書き込みは受けない", async () => {
  const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" });
  const r = await worker.fetch(new Request(`${O}/api/mcp`, { method: "POST", body, headers: { "Content-Type": "application/json" } }), {} as never, ctx) as Response;
  assert.equal(r.status, 401);
  assert.equal((await get("/api/mcp/server-card", "POST")).status, 405);
});

test("案内: 全ページの head から一覧へたどれる", () => {
  for (const p of ["index", "labs", "pass"]) assert.match(readFileSync(join(import.meta.dirname, "..", "public", `${p}.html`), "utf8"), /<link rel="ai-catalog" href="\/\.well-known\/ai-catalog\.json"/);
});
