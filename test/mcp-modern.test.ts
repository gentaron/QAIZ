import { test } from "node:test";
import assert from "node:assert/strict";
import { handleMcp } from "../src/mcp.ts";
import type { ApiGet, Meter } from "../src/mcp.ts";

const V = "2026-07-28";
const P = "io.modelcontextprotocol/";
const get: ApiGet = async () => new Response(JSON.stringify({ ok: 1 }));

function build(method: string, params: Record<string, unknown> = {}, headers: Record<string, string | null> = {}, meta: Record<string, unknown> = {}) {
  const h: Record<string, string | null> = { "MCP-Protocol-Version": V, "Mcp-Method": method, ...(params.name ? { "Mcp-Name": String(params.name) } : {}), ...headers };
  return new Request("https://q.test/api/mcp", {
    method: "POST",
    headers: Object.fromEntries(Object.entries(h).filter((e): e is [string, string] => e[1] !== null)),
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: { ...params, _meta: { [`${P}protocolVersion`]: V, [`${P}clientCapabilities`]: {}, ...meta } } }),
  });
}
async function send(req: Request, meter?: Meter) {
  const res = await handleMcp(req, get, undefined, undefined, meter);
  return { status: res.status, body: (await res.json()) as any };
}

test("mcp 2026-07-28: initialize 無しで、案内・一覧・呼び出しに答える", async () => {
  const d = await send(build("server/discover"));
  assert.equal(d.status, 200);
  assert.deepEqual(d.body.result.supportedVersions, [V]);
  const l = await send(build("tools/list"));
  assert.ok(l.body.result.tools.length > 5);
  for (const r of [d, l]) {
    assert.equal(r.body.result.resultType, "complete");
    assert.equal(r.body.result.cacheScope, "private");
    assert.ok(r.body.result.ttlMs > 0);
    assert.equal(r.body.result._meta[`${P}serverInfo`].name, "qaiz");
  }
  const c = await send(build("tools/call", { name: "qaiz_almanac", arguments: {} }));
  assert.equal(c.status, 200);
  assert.equal(c.body.result.resultType, "complete");
  assert.equal(c.body.result.ttlMs, undefined);
  assert.match(c.body.result.content[0].text, /untrusted-data/);
});

test("mcp 2026-07-28: 食い違い・欠け・知らない版は断り、回数も数えない (わざと壊す)", async () => {
  let spent = 0;
  const meter: Meter = async (n) => { spent += n; return null; };
  const call = { name: "qaiz_almanac" };
  const cases: [Request, number, number][] = [
    [build("tools/call", call, { "Mcp-Name": "qaiz_feed" }), 400, -32020],
    [build("tools/call", call, { "Mcp-Name": null }), 400, -32020],
    [build("tools/call", call, { "Mcp-Name": "=?base64?%%%?=" }), 400, -32020],
    [build("tools/call", call, { "Mcp-Method": "tools/list" }), 400, -32020],
    [build("tools/call", call, { "MCP-Protocol-Version": null }), 400, -32020],
    [build("tools/call", call, { "MCP-Protocol-Version": "2025-11-25" }), 400, -32020],
    [build("tools/call", call, {}, { [`${P}clientCapabilities`]: undefined }), 400, -32602],
    [build("tools/call", call, {}, { [`${P}protocolVersion`]: undefined }), 400, -32602],
    [build("tools/call", call, { "MCP-Protocol-Version": "2099-01-01" }, { [`${P}protocolVersion`]: "2099-01-01" }), 400, -32022],
    [build("ping"), 404, -32601],
    [build("subscriptions/listen"), 404, -32601],
  ];
  for (const [req, status, code] of cases) {
    const r = await send(req, meter);
    assert.deepEqual([r.status, r.body.error?.code], [status, code]);
  }
  assert.equal(spent, 0);
  const r = await send(build("tools/list", {}, { "MCP-Protocol-Version": "2099-01-01" }, { [`${P}protocolVersion`]: "2099-01-01" }));
  assert.deepEqual(r.body.error.data, { supported: [V], requested: "2099-01-01" });
});

test("mcp 2026-07-28: 包まれた道具名は開いてから比べ、無料枠も効く", async () => {
  const name = `=?base64?${btoa("qaiz_almanac")}?=`;
  assert.equal((await send(build("tools/call", { name: "qaiz_almanac" }, { "Mcp-Name": name }))).status, 200);
  const r = await send(build("tools/call", { name: "qaiz_almanac" }), async () => "使い切りました");
  assert.equal(r.body.result.isError, true);
  assert.equal(r.body.result.resultType, "complete");
});

test("mcp: 旧版の相手には、これまでと同じ形で答える", async () => {
  const req = new Request("https://q.test/api/mcp", {
    method: "POST", headers: { "MCP-Protocol-Version": "2025-11-25" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: { _meta: { progressToken: 1 } } }),
  });
  const r = await send(req);
  assert.deepEqual(Object.keys(r.body.result), ["tools"]);
});

test("mcp: 出どころの怪しい Origin は 403", async () => {
  for (const [origin, status] of [["null", 403], ["http://evil.test", 403], ["https://claude.ai", 200], ["http://localhost:6274", 200],
    // 手元のアプリ (Tauri / Electron) と、家の中のパソコンで動かす画面 (llama.cpp など)
    ["tauri://localhost", 200], ["http://tauri.localhost", 200], ["app://-", 200], ["http://192.168.1.20:8080", 200], ["http://10.0.0.5:3000", 200], ["http://172.16.0.9", 200],
    ["http://172.32.0.1", 403], ["http://192.168.1.20.evil.test", 403], ["http://8.8.8.8", 403], ["file://", 403]] as const) {
    assert.equal((await send(build("tools/list", {}, { Origin: origin }))).status, status, origin);
  }
});
