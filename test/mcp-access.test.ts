import { test } from "node:test";
import assert from "node:assert/strict";
import worker from "../src/index.ts";
import { FREE_CALLS_PER_MONTH, identify, spend } from "../src/mcp-access.ts";
import { AnalyticsStore } from "../src/storage.ts";
import type { Env } from "../src/types.ts";

const OWNER = "owner-key-000000000000000000";
const GUEST = "guest-key-111111111111111111";

function setup(extra: Record<string, string> = {}) {
  const data = new Map<string, unknown>();
  const store = new AnalyticsStore({
    storage: { get: async (k: string) => data.get(k), put: async (k: string, v: unknown) => void data.set(k, v) },
  });
  const names: string[] = [];
  const env = {
    UNDERCURRENT_INTELLIGENCE_URL: "",
    MCP_OWNER_KEY: OWNER,
    MCP_GUEST_1: GUEST,
    STORE: {
      idFromName: (n: string) => { names.push(n); return n; },
      get: () => ({ fetch: (u: string, i: RequestInit) => store.fetch(new Request(u, i)) }),
    },
    ...extra,
  } as unknown as Env;
  return { env, data, names };
}

let ip = 0;
const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;
const message = (method: string, id = 1) => ({ jsonrpc: "2.0", id, method, params: { name: "qaiz_rights", arguments: {} } });
function post(env: Env, body: unknown, { key, bearer }: { key?: string; bearer?: string } = {}) {
  const headers: Record<string, string> = { "Content-Type": "application/json", "CF-Connecting-IP": `203.0.113.${++ip % 250}` };
  if (bearer) headers.Authorization = `Bearer ${bearer}`;
  return worker.fetch(new Request(`https://q.test/api/mcp${key ? `?key=${key}` : ""}`, {
    method: "POST", headers, body: JSON.stringify(body),
  }), env, ctx);
}

test("招待制: 鍵が無い・違う・短い要求は 401 で、保存領域に触れない", async () => {
  const { env, names } = setup({ MCP_GUEST_2: "short" });
  for (const auth of [{}, { key: "x".repeat(28) }, { bearer: GUEST.slice(0, -1) }, { key: "short" }]) {
    const res = await post(env, message("tools/call"), auth);
    assert.equal(res.status, 401);
    assert.doesNotMatch(await res.text(), /key-/);
  }
  assert.deepEqual(names, []);
});

test("招待制: 鍵が 1 本も登録されていなければ、誰も通さない", async () => {
  const { env } = setup({ MCP_OWNER_KEY: "", MCP_GUEST_1: "" });
  for (const key of [OWNER, GUEST, ""]) {
    assert.equal(await identify(new Request(`https://q.test/api/mcp?key=${key}`), env), null);
  }
});

test("招待制: 招待キーは 3 本で終わり、4 本目の名前は効かない", async () => {
  const fourth = "guest-key-444444444444444444";
  const { env } = setup({ MCP_GUEST_4: fourth });
  assert.equal(await identify(new Request(`https://q.test/?key=${fourth}`), env), null);
});

test("無料枠: 接続と一覧は数えず、道具の呼び出しだけを数える", async () => {
  const { env, data } = setup();
  assert.equal((await post(env, message("tools/list"), { key: GUEST })).status, 200);
  assert.equal(data.size, 0);
  const res = await post(env, message("tools/call"), { bearer: GUEST });
  assert.equal(((await res.json()) as any).result.isError, undefined);
  assert.deepEqual([...data.values()], [1]);
});

test("無料枠: 使い切ると断り、まとめて送っても、同時に送っても超えない", async () => {
  const { env, data } = setup();
  const batch = Array.from({ length: 10 }, (_, i) => message("tools/call", i));
  await Promise.all([1, 2, 3, 4].map(() => post(env, batch, { key: GUEST })));
  assert.deepEqual([...data.values()], [FREE_CALLS_PER_MONTH]);
  const refused = ((await (await post(env, message("tools/call"), { key: GUEST })).json()) as any).result;
  assert.equal(refused.isError, true);
  assert.match(refused.content[0].text, /使い切りました/);
  assert.equal((await post(env, message("tools/list"), { key: GUEST })).status, 200, "一覧はまだ見られる");
});

test("無料枠: 所有者は数えない。月が変われば戻る", async () => {
  const { env, data } = setup();
  await post(env, message("tools/call"), { key: OWNER });
  assert.equal(data.size, 0);
  const guest = { id: "MCP_GUEST_1", limit: 2 } as const;
  assert.equal((await spend(env, guest, 2, Date.UTC(2027, 0, 31))).ok, true);
  assert.equal((await spend(env, guest, 1, Date.UTC(2027, 0, 31))).ok, false);
  assert.equal((await spend(env, guest, 1, Date.UTC(2027, 1, 1))).ok, true);
});

test("無料枠: 数えられないときは通さない", async () => {
  const { env } = setup();
  env.STORE = { idFromName: () => "x", get: () => ({ fetch: async () => new Response("", { status: 500 }) }) } as never;
  const out = ((await (await post(env, message("tools/call"), { key: GUEST })).json()) as any).result;
  assert.equal(out.isError, true);
  assert.match(out.content[0].text, /確認できない/);
});
