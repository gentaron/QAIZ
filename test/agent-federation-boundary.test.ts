import { test } from "node:test";
import assert from "node:assert/strict";
import { dispatch } from "../src/mcp.ts";
import type { ApiGet } from "../src/mcp.ts";

test("dynamic MCP reads cannot bypass the rights policy", async () => {
  const calls: string[] = [];
  const get: ApiGet = async p => {
    calls.push(p);
    return new Response(JSON.stringify({ ok: true }));
  };
  const allow = (p: string) => p === "/api/health";
  const call = async (name: string, args: Record<string, unknown>) =>
    await dispatch({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }, get, allow) as {result: {isError?:boolean;content:{text:string}[]}};
  for (const [name,args] of [
    ["qaiz_api",{path:"/api/social"}],
    ["fetch",{id:"api:/api/social"}],
    ["fetch",{id:"symbol:7203.T"}],
  ] as const) {
    const r = await call(name,args);
    assert.equal(r.result.isError,true);
    assert.match(r.result.content[0].text,/451/);
  }
  assert.deepEqual(calls,[]);
  const ok=await call("qaiz_api",{path:"/api/health"});
  assert.notEqual(ok.result.isError,true);
  assert.deepEqual(calls,["/api/health"]);
});
