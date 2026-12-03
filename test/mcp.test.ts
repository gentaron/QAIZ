import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { TOOLS, checkPath, handleMcp, paginate } from "../src/mcp.ts";
import type { ApiGet } from "../src/mcp.ts";

/** 内部 API の偽物。呼ばれたパスを記録し、決めた応答を返す */
function fakeApi(routes: Record<string, unknown>, headers: Record<string, string> = {}) {
  const calls: string[] = [];
  const get: ApiGet = async (p) => {
    calls.push(p);
    const path = p.split("?")[0];
    if (!(path in routes)) return new Response(JSON.stringify({ error: `no route ${path}` }), { status: 404 });
    return new Response(JSON.stringify(routes[path]), { status: 200, headers });
  };
  return { get, calls };
}

let seq = 0;
async function rpc(get: ApiGet, method: string, params: Record<string, unknown> = {}) {
  const res = await handleMcp(new Request("https://q.test/api/mcp", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: ++seq, method, params }),
  }), get);
  return (await res.json()) as { result?: any; error?: { code: number } };
}
const call = async (get: ApiGet, name: string, args: Record<string, unknown> = {}) =>
  (await rpc(get, "tools/call", { name, arguments: args })).result as { content: { text: string }[]; isError?: boolean };

test("mcp: initialize / tools/list / 通知 / GET の基本動作", async () => {
  const { get } = fakeApi({});
  const init = await rpc(get, "initialize", { protocolVersion: "2025-06-18" });
  assert.equal(init.result.protocolVersion, "2025-06-18");
  assert.equal(init.result.serverInfo.name, "qaiz");
  assert.equal((await rpc(get, "initialize", { protocolVersion: "x" })).result.protocolVersion, "2025-11-25");

  const list = await rpc(get, "tools/list");
  const names = list.result.tools.map((t: { name: string }) => t.name);
  assert.deepEqual(names, TOOLS.map((t) => t.name));
  assert.ok(names.includes("search") && names.includes("fetch"));
  assert.ok(list.result.tools.every((t: any) => t.annotations.readOnlyHint === true && t.inputSchema.properties.char_offset));

  const n = await handleMcp(new Request("https://q.test/api/mcp", {
    method: "POST", body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
  }), get);
  assert.equal(n.status, 202);
  assert.equal((await handleMcp(new Request("https://q.test/api/mcp"), get)).status, 405);
  assert.equal((await rpc(get, "nope/method")).error?.code, -32601);
});

test("mcp: 書き込み系と危ないパスは呼ばない (わざと壊した入力で落ちること)", async () => {
  for (const bad of ["/api/refresh", "/api/physical/refresh", "/api/mcp", "/etc/passwd", "/api/../x", "https://evil/api/x", "/api/a?b"]) {
    assert.throws(() => checkPath(bad), Error, bad);
  }
  assert.equal(checkPath("/api/symbol/7203.T"), "/api/symbol/7203.T");

  const { get, calls } = fakeApi({ "/api/refresh": { ok: true } });
  const r = await call(get, "qaiz_api", { path: "/api/refresh" });
  assert.equal(r.isError, true);
  assert.deepEqual(calls, [], "ブロックしたパスへは内部呼び出しも発生しない");
});

test("mcp: HTTP エラーと銘柄レコード読み込み失敗を隠さない", async () => {
  const { get } = fakeApi({});
  const r = await call(get, "qaiz_symbol", { symbol: "ZZZZ" });
  assert.equal(r.isError, true);
  assert.match(r.content[0].text, /HTTP 404/);

  const marked = fakeApi({ "/api/overview": { list: [] } }, { "X-QAIZ-Records-Error": "boom" });
  const o = await call(marked.get, "qaiz_overview");
  assert.match(o.content[0].text, /^\[注意: 銘柄レコードを読めずに/);
});

test("mcp: snapshot は失敗したデータセットを「取得失敗」と明記し、他は返す", async () => {
  const { get, calls } = fakeApi({ "/api/overview": { generatedAt: "2026-12-01T00:00:00Z", v: null } });
  const r = await call(get, "qaiz_snapshot", { max_chars: 200000 });
  const text = r.content[0].text;
  assert.match(text, /概況 \(\/api\/overview\) =+\n\{"generatedAt":"2026-12-01T00:00:00Z","v":null\}/);
  assert.match(text, /セクター見通し \(\/api\/outlook\) \[取得失敗\]/);
  assert.ok(calls.every((c) => c.startsWith("/api/") && !c.includes("refresh")));

  const only = fakeApi({ "/api/overview": {} });
  await call(only.get, "qaiz_snapshot", { sections: ["/api/overview"] });
  assert.deepEqual(only.calls, ["/api/overview"]);
});

test("mcp: screener は配列の filters/sort を f=/sort= の繰り返しに直す", async () => {
  const { get, calls } = fakeApi({ "/api/screener": { rows: [] } });
  await call(get, "qaiz_screener", { region: "JP", filters: ["per:lte:15", "roe:gte:10"], sort: ["roe:desc"], limit: 5 });
  const u = new URL("https://x" + calls[0]);
  assert.equal(u.pathname, "/api/screener");
  assert.deepEqual(u.searchParams.getAll("f"), ["per:lte:15", "roe:gte:10"]);
  assert.deepEqual(u.searchParams.getAll("sort"), ["roe:desc"]);
  assert.equal(u.searchParams.get("region"), "JP");
  assert.equal(u.searchParams.get("limit"), "5");
});

test("mcp: search → fetch (ChatGPT コネクタ形式)", async () => {
  const { get } = fakeApi({
    "/api/universe": { instruments: [
      { symbol: "7203.T", name: "Toyota Motor", nameJa: "トヨタ自動車", region: "JP", sector: "autos", industry: null },
      { symbol: "AAPL", name: "Apple", region: "US", sector: "tech" },
    ] },
    "/api/symbol/7203.T": { symbol: "7203.T", per: null },
  });
  const s = JSON.parse((await call(get, "search", { query: "トヨタ" })).content[0].text);
  assert.deepEqual(s.results.map((r: { id: string }) => r.id), ["symbol:7203.T"]);
  const f = JSON.parse((await call(get, "fetch", { id: "symbol:7203.T" })).content[0].text);
  assert.equal(f.id, "symbol:7203.T");
  assert.equal(JSON.parse(f.text).per, null, "null は null のまま (0 にしない)");
  assert.equal((await call(get, "fetch", { id: "api:/api/refresh" })).isError, true);
});

test("paginate: 黙って切らず続きの位置を書く", () => {
  const t = "x".repeat(2500);
  assert.match(paginate(t, { max_chars: 1000 }), /char_offset=1000/);
  assert.match(paginate(t, { char_offset: 2000, max_chars: 1000 }), /終端: 2000〜2500/);
  assert.equal(paginate("abc"), "abc");
});

test("index.ts は /api/mcp を既存の /api/* より前で受け、GET だけを内部で投げる", () => {
  const src = readFileSync(import.meta.dirname + "/../src/index.ts", "utf8");
  const mcpAt = src.indexOf('url.pathname === "/api/mcp"');
  const apiAt = src.indexOf('url.pathname.startsWith("/api/")', mcpAt > 0 ? 0 : undefined);
  assert.ok(mcpAt > 0 && mcpAt < apiAt);
  assert.match(src, /handleMcp\(request, \(p\) => route\(new Request\(url\.origin \+ p, \{ method: "GET" \}\), env, ctx\)\)/);
});
