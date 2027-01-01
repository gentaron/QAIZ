import { test } from "node:test";
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import { createPublicKey, generateKeyPairSync, verify } from "node:crypto";
import { readFileSync } from "node:fs";
import worker from "../src/index.ts";
import { guardFetch } from "../src/compliance/egress.ts";
import { REGISTRY, decide, useRegistryForTesting } from "../src/compliance/rights.ts";
import type { RightsRegistry } from "../src/compliance/rights.ts";
import { compareVersions, eolLine, fast, loadFact, parseItem } from "../src/fast/facts.ts";
import { risk, streakProbability } from "../src/fast/risk.ts";
import { cdpAuthorizer } from "../src/pay/cdp.ts";
import { BASE, CDP, FEATURE, PASS, handlePass, salesBlockers } from "../src/pay/pass.ts";
import { AnalyticsStore } from "../src/storage.ts";
import type { Env } from "../src/types.ts";

const FAST = ["endoflife-date", "osv-dev"];
const ok = { reviewer: "owner", reviewedAt: "2026-12-30", evidence: ["fixture"] };
/** 所有者が確認し終えた、という架空の台帳 */
function cleared(sell = true): RightsRegistry {
  const reg = structuredClone(REGISTRY);
  for (const s of reg.sources) if (FAST.includes(s.id)) Object.assign(s, ok, { licenseStatus: "cleared", automatedAccess: "allowed", commercialUse: "allowed", redistribution: "allowed", mcpDistribution: "allowed" });
  for (const k of ["eol", "osv"]) Object.assign(reg.features[`public-curation:/api/fast/${k}/`], ok, { status: "cleared" });
  if (sell) Object.assign(reg.features[FEATURE], ok, { status: "cleared" });
  return reg;
}
test("購入画面: 財布が無いときの行き先は、財布アプリでこの購入ページを開く正式な形だけ", () => {
  const html = readFileSync(`${import.meta.dirname}/../public/pass.html`, "utf8");
  const sheet = html.match(/<dialog id="wallet-sheet"[\s\S]*?<\/dialog>/)![0];
  assert.deepEqual([...sheet.matchAll(/href="([^"]+)"/g)].map((m) => m[1]), [
    "https://link.metamask.io/dapp/minaeureka.fyi/pass",
    `https://go.cb-w.com/dapp?cb_url=${encodeURIComponent("https://minaeureka.fyi/pass")}`,
    "https://metamask.io/download/",
  ]);
});

/** 所有者が確認する前の台帳。出荷している台帳の状態に左右されず、関門を検査する */
function unsold(): RightsRegistry {
  const reg = structuredClone(REGISTRY);
  Object.assign(reg.features[FEATURE], { status: "unverified", reviewer: null, reviewedAt: null, evidence: [] });
  return reg;
}
function use(t: TestContext, reg: RightsRegistry) { useRegistryForTesting(reg); t.after(() => useRegistryForTesting(null)); }
/** 外の世界の代わり */
function net(t: TestContext, answer: (url: string, init: RequestInit) => Response | Promise<Response>) {
  const real = globalThis.fetch, calls: string[] = [];
  globalThis.fetch = (async (u: string, i: RequestInit = {}) => { calls.push(String(u)); return answer(String(u), i); }) as typeof fetch;
  t.after(() => { globalThis.fetch = real; });
  return calls;
}
const GHSA = (id: string, severity: string, fixed: string | null, extra = {}) => ({ id, aliases: [], database_specific: { severity }, affected: [{ package: { ecosystem: "npm", name: "next" }, ranges: [{ type: "SEMVER", events: [{ introduced: "15.0.0" }, ...(fixed ? [{ fixed }] : [])] }] }], ...extra });

/* ---------- 即答 ---------- */

test("即答: 書き方を推測しない。危ない名前と版は断る", () => {
  assert.deepEqual(parseItem("npm:@types/node@20.1.0"), { kind: "npm", name: "@types/node", version: "20.1.0" });
  assert.deepEqual(parseItem("eol:Node@v20"), { kind: "eol", name: "nodejs", version: "20" });
  for (const bad of ["next", "npm:next", "pypi:torch", "npm:", "npm:../x", "npm:a/b/c", "pypi:a b", "npm:x@1?y", "eol:../../a", "gem:x"]) assert.throws(() => parseItem(bad), Error, bad);
});

test("即答: 版は数字として比べ、読めないものは並べない", () => {
  assert.ok(compareVersions("9.10.0", "9.9.0")! > 0);
  assert.ok(compareVersions("2.0.0-rc.1", "2.0.0")! < 0);
  assert.equal(compareVersions("1.0", "1.0.0"), 0);
  assert.ok(compareVersions("1.0.post1", "1.0") !== null);
  assert.equal(compareVersions("2.0.0-rc.1", "2.0.0-beta.2"), null);
  assert.equal(compareVersions("latest", "1.0.0"), null);
});

test("即答: 不具合は別名をまとめ、撤回を除き、直った版が分からないときは言い切らない", async (t) => {
  let vulns: unknown[] = [];
  const calls = net(t, () => Response.json({ vulns }));
  const get = async (p: string) => { const u = new URL(p, "https://x"), s = u.pathname.split("/"); return Response.json(await loadFact("osv", `${s[4]}/${s[5]}`, u.searchParams.get("version"))); };
  vulns = [GHSA("GHSA-a", "HIGH", "15.1.2", { aliases: ["CVE-1"] }), GHSA("GHSA-b", "CRITICAL", "15.2.3"), { id: "PYSEC-1", aliases: ["CVE-1"] }, GHSA("GHSA-w", "HIGH", null, { withdrawn: "2026-01-01" })];
  let s = await fast(["npm:next@15.0.0"], get);
  assert.match(s, /^npm:next@15\.0\.0 \| 不具合 2 件・最高 CRITICAL \(GHSA-b、CVE-1\)・全部直る版 15\.2\.3 \| https:\/\/osv\.dev\/vulnerability\/GHSA-b \| 出典 OSV\.dev/);
  vulns = [GHSA("GHSA-a", "HIGH", "15.1.2"), GHSA("GHSA-c", "LOW", null)];
  assert.match(await fast(["npm:next@15.0.0"], get), /直った版が不明なものあり/);
  vulns = [{ id: "MAL-2026-1" }];
  assert.match(await fast(["npm:next@15.0.0"], get), /危険: 悪意のある版/);
  vulns = [];
  assert.match(await fast(["npm:next@15.0.0"], get), /安全の保証ではない/);
  // 利用条件を確かめていない記録は中身を出さず、「なし」とも言わない
  vulns = [{ id: "XYZ-1", summary: "secret" }];
  s = await fast(["npm:next@15.0.0"], get);
  assert.match(s, /ほかに 1 件/);
  assert.doesNotMatch(s, /不具合なし|XYZ|secret/);
  vulns = [GHSA("GHSA-a", "HIGH", "15.1.2"), { id: "XYZ-1" }];
  assert.doesNotMatch(await fast(["npm:next@15.0.0"], get), /全部直る版/);
  assert.ok(calls.every((u) => new URL(u).host === "api.osv.dev"));
  s = await fast(["next", "npm:next@1.0.0"], async () => new Response("{}", { status: 451 }));
  assert.match(s, /^next: 頭に.*\nnpm:next@1.0.0: 停止中/);
});

test("即答: サポート期限は細かい版から系列を探し、無いものは無いと言う", () => {
  const fact = { releases: [{ name: "24", lts: true, eol: false, eolFrom: "2028-04-30", maintained: true, latest: "24.9.0" }, { name: "18", lts: true, eol: true, eolFrom: "2025-04-30", maintained: false, latest: "18.20.8" }] };
  assert.match(eolLine(parseItem("eol:node"), fact), /サポート中: 24 LTS 終了予定 2028-04-30 最新 24\.9\.0 \| 直近の終了: 18 \(2025-04-30\)/);
  assert.match(eolLine(parseItem("eol:node@18.2.0"), fact), /18 LTS 終了 2025-04-30.*サポート切れ/);
  assert.match(eolLine(parseItem("eol:node@99"), fact), /載っていない/);
});

test("即答: 出荷時に開いている公開面を固定する。/api/fast/ は MCP だけで配り、素の URL は 403。npm と PyPI の登録所は無い", async (t) => {
  const open = ["eol/nodejs", "osv/npm/next"].map((p) => `/api/fast/${p}`);
  for (const p of open) assert.equal(decide(p, "mcp").allowed, true, p);
  for (const p of ["/api/fast/npm/next", "/api/fast/pypi/torch"]) assert.equal(decide(p, "mcp").allowed, false, p);
  assert.ok(!REGISTRY.sources.some((s) => s.hosts.some((h) => ["registry.npmjs.org", "pypi.org"].includes(h))));
  assert.deepEqual(Object.keys(REGISTRY.features).filter((k) => k.startsWith("public-curation:") && REGISTRY.features[k].status === "cleared").sort(), ["public-curation:/api/economy/companies", "public-curation:/api/economy/euro", "public-curation:/api/economy/us-labor", "public-curation:/api/economy/us-rates", "public-curation:/api/economy/world", "public-curation:/api/fast/eol/", "public-curation:/api/fast/osv/", "public-curation:/api/fast/stock/"]);
  const calls = net(t, () => Response.json({}));
  const { env } = shop();
  for (const p of open) assert.equal((await worker.fetch(new Request(`https://q.test${p}`), env, ctx)).status, 403);
  assert.deepEqual(calls, []);
});

/* ---------- 計算 ---------- */

test("計算: 損の上限・戻すのに要る上昇・連敗の確率。助言はしない", () => {
  assert.match(risk({ mode: "size", equity: 10_000, risk_percent: 1, entry: 50, stop: 45 }), /損の上限 100 .*数量 20 単位.*投資助言でもない/);
  assert.match(risk({ mode: "recover", loss_percent: 50 }), /\+100%/);
  assert.ok(Math.abs(streakProbability(3, 2, 0.5) - 3 / 8) < 1e-12);
  assert.ok(Math.abs(streakProbability(5, 1, 0.3) - (1 - 0.7 ** 5)) < 1e-12);
  assert.match(risk({ mode: "check", topic: "loss" }), /専門家へ/);
  for (const bad of [{ mode: "size", equity: 1 }, { mode: "size", equity: 1, risk_percent: 1, entry: 5, stop: 5 }, { mode: "recover", loss_percent: 100 }, { mode: "x" }]) assert.throws(() => risk(bad));
});

/* ---------- 回数券 ---------- */

const PAY_TO = "0xC985000861C0cC9EfC0D81c7bE24232CC5B8Def1";
const TX = `0x${"c".repeat(64)}`;
const ed = generateKeyPairSync("ed25519");
const jwk = ed.privateKey.export({ format: "jwk" });
const SECRET = Buffer.concat([Buffer.from(jwk.d!, "base64url"), Buffer.from(jwk.x!, "base64url")]).toString("base64");
const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;
const NOW = Date.now();

function shop(extra: Record<string, string | undefined> = {}) {
  const data = new Map<string, any>();
  const store = new AnalyticsStore({ storage: { get: async (k: string) => data.get(k), put: async (k: string, v: unknown) => void data.set(k, v), delete: async (k: string) => data.delete(k) } });
  const env = { UNDERCURRENT_INTELLIGENCE_URL: "", MCP_OWNER_KEY: "o".repeat(32), X402_PAY_TO: PAY_TO, CDP_API_KEY_ID: "kid", CDP_API_KEY_SECRET: SECRET,
    STORE: { idFromName: (n: string) => n, get: () => ({ fetch: (u: string, i: RequestInit) => store.fetch(new Request(u, i)) }) }, ...extra } as unknown as Env;
  return { env, data };
}
let n = 0;
function payment(over: Record<string, unknown> = {}, acc: Record<string, unknown> = {}) {
  const s = Math.floor(NOW / 1000);
  const authorization = { from: `0x${"a".repeat(40)}`, to: PAY_TO, value: PASS.amount, validAfter: String(s - 600), validBefore: String(s + 60), nonce: `0x${(++n).toString(16).padStart(64, "0")}`, ...over };
  const accepted = { scheme: "exact", network: BASE.network, amount: PASS.amount, asset: BASE.asset, payTo: PAY_TO, maxTimeoutSeconds: 60, ...acc };
  return btoa(JSON.stringify({ x402Version: 2, accepted, payload: { signature: `0x${"1".repeat(130)}`, authorization } }));
}
const ask = (env: Env, header?: string, now = NOW) => handlePass(new Request("https://q.test/api/pass", header ? { headers: { "PAYMENT-SIGNATURE": header } } : {}), env, () => now);
const cdp = (settle: () => Response | Promise<Response> = () => Response.json({ success: true, transaction: TX, network: BASE.network }), verdict: unknown = { isValid: true }) =>
  (u: string) => (u.endsWith("/verify") ? Response.json(verdict) : settle());

test("券: 所有者の確認・受取先・決済の鍵のどれが欠けても、条件すら見せない", async (t) => {
  const calls = net(t, cdp());
  use(t, unsold());
  assert.equal((await ask(shop().env, payment())).status, 451);
  use(t, cleared());
  assert.deepEqual(salesBlockers(shop().env), []);
  for (const miss of [{ X402_PAY_TO: undefined }, { X402_PAY_TO: `0x${"0".repeat(40)}` }, { CDP_API_KEY_ID: undefined }, { CDP_API_KEY_SECRET: undefined }, { MCP_OWNER_KEY: "short" }]) {
    const r = await ask(shop(miss).env, payment());
    assert.equal(r.status, 451, JSON.stringify(miss));
    assert.equal(r.headers.get("PAYMENT-REQUIRED"), null);
  }
  const unreadable = await ask(shop({ CDP_API_KEY_SECRET: "bad" }).env, payment()); // pragma: allowlist secret (読めない鍵の見本)
  assert.deepEqual([unreadable.status, (await unreadable.json() as any).charged], [503, false]);
  assert.deepEqual(calls, []);
});

test("券: 条件は Base の 1 USDC で固定。1 つでも違う署名は、決済の事業者に渡さない", async (t) => {
  use(t, cleared());
  const calls = net(t, cdp());
  const { env, data } = shop();
  const offer = JSON.parse(atob((await ask(env)).headers.get("PAYMENT-REQUIRED")!));
  assert.deepEqual(offer.accepts[0], { scheme: "exact", network: "eip155:8453", amount: "1000000", asset: BASE.asset, payTo: PAY_TO, maxTimeoutSeconds: 60, extra: { name: "USD Coin", version: "2" } });
  const evil = `0x${"e".repeat(40)}`, s = Math.floor(NOW / 1000);
  for (const [name, h] of Object.entries({
    宛先: payment({ to: evil }), 金額: payment({ value: "1" }), 期限切れ: payment({ validBefore: String(s - 1) }), 長すぎる: payment({ validBefore: String(s + 9_999) }), 未来: payment({ validAfter: String(s + 50) }),
    受諾額: payment({}, { amount: "1" }), チェーン: payment({}, { network: "eip155:84532" }), トークン: payment({}, { asset: evil }), 形: payment({ nonce: "0x1" }),
  })) {
    const r = await ask(env, h);
    assert.equal(r.status, 402, name);
    assert.equal((await r.json() as any).charged, false, name);
  }
  assert.equal((await ask(env, "%%%")).status, 400);
  assert.deepEqual([calls.length, data.size], [0, 0]);
});

test("券: 買う → 100 回使える → 尽きたら断る。鍵は保存せず、同じ支払いには同じ鍵", async (t) => {
  use(t, cleared());
  const calls = net(t, cdp());
  const { env, data } = shop();
  const h = payment();
  const bought = await (await ask(env, h)).json() as any;
  assert.match(bought.key, /^qp_[\w-]{43}$/);
  assert.equal(bought.transaction, TX);
  assert.ok(!JSON.stringify([...data]).includes(bought.key), "鍵そのものを保存しない");
  const call = (count = 1, key = bought.key) => worker.fetch(new Request(`https://q.test/api/mcp?key=${key}`, { method: "POST", headers: { "Content-Type": "application/json", "CF-Connecting-IP": `198.51.100.${++n % 250}` }, body: JSON.stringify(Array.from({ length: count }, (_, id) => ({ jsonrpc: "2.0", id, method: "tools/call", params: { name: "qaiz_risk", arguments: { mode: "recover", loss_percent: 50 } } }))) }), env, ctx);
  assert.match(await (await call()).text(), /\+100%/);
  // 取り直しても、残りは戻らない
  assert.equal((await (await ask(env, h, NOW + 60_000)).json() as any).key, bought.key);
  assert.equal(calls.length, 2, "二度目は送金しない");
  for (let i = 0; i < 6; i++) assert.match(await (await call(16)).text(), /\+100%/);
  const over = await (await call(4)).text();
  assert.match(over, /残り \(3 回\) が足りません/);
  assert.match(await (await call(3)).text(), /\+100%/);
  assert.match(await (await call()).text(), /残り \(0 回\)/);
  assert.equal((await call(1, `qp_${"x".repeat(43)}`)).status, 401, "買っていない鍵は通さない");
  const pass = [...data.values()].find((v) => v.calls === 100);
  Object.assign(pass, { used: 0, expiresAt: 1 });
  assert.match(await (await call()).text(), /期限が切れています/);
});

test("券: 送金の結果が分からないときは鍵を渡さず、再送金もしない。送られていない失敗だけやり直せる", async (t) => {
  use(t, cleared());
  let settle: () => Response | Promise<Response> = () => { throw new Error("切断"); };
  const calls = net(t, (u) => cdp(settle)(u));
  const { env, data } = shop();
  const lost = payment();
  for (let i = 0; i < 2; i++) {
    const r = await ask(env, lost), b = await r.json() as any;
    assert.deepEqual([r.status, b.charged, b.key], [503, "unknown", undefined]);
  }
  assert.equal(calls.length, 2, "2 回目は事業者に聞き直さない");
  for (const odd of [{ success: true, transaction: TX, network: "eip155:1" }, { success: true, transaction: "0x1", network: BASE.network }, { success: false, transaction: TX, errorReason: "x" }]) {
    settle = () => Response.json(odd);
    assert.equal((await ask(env, payment())).status, 503);
  }
  settle = () => Response.json({ success: false, transaction: "", errorReason: "insufficient_funds" });
  const again = payment();
  assert.equal((await ask(env, again)).status, 402);
  settle = () => Response.json({ success: true, transaction: TX, network: BASE.network });
  assert.equal((await ask(env, again)).status, 200);
  assert.equal([...data.values()].filter((v) => v.calls === 100).length, 1);
});

test("券: 同じ支払いを同時に出しても送金は 1 回。検証で落ちた支払いは記録しない", async (t) => {
  use(t, cleared());
  let settles = 0;
  net(t, cdp(async () => { settles += 1; await new Promise((r) => setTimeout(r, 20)); return Response.json({ success: true, transaction: TX, network: BASE.network }); }));
  const { env } = shop(), h = payment();
  const codes = (await Promise.all([ask(env, h), ask(env, h), ask(env, h)])).map((r) => r.status).sort();
  assert.deepEqual([codes, settles], [[200, 409, 409], 1]);
  const other = shop();
  net(t, cdp(undefined, { isValid: false, invalidReason: "invalid_signature" }));
  assert.equal((await ask(other.env, payment())).status, 402);
  assert.equal(other.data.size, 0);
});

test("券: CDP への署名が正しく、決済の通信は販売の確認が済むまで外に出ない", async () => {
  const auth = await cdpAuthorizer("kid", SECRET, () => NOW);
  const [h, b, sig] = (await auth!("POST", `${CDP}/verify`)).slice(7).split(".");
  assert.ok(verify(null, Buffer.from(`${h}.${b}`), createPublicKey(ed.publicKey.export({ format: "pem", type: "spki" }).toString()), Buffer.from(sig, "base64url")));
  assert.deepEqual(JSON.parse(Buffer.from(b, "base64url").toString()).uris, ["POST api.cdp.coinbase.com/platform/v2/x402/verify"]);
  let sent = 0;
  const inner = (async () => { sent += 1; return new Response("{}"); }) as typeof fetch;
  await assert.rejects(guardFetch(inner, unsold())(`${CDP}/settle`, { method: "POST" }));
  const open = guardFetch(inner, cleared());
  await assert.rejects(open(`${CDP}/other`, { method: "POST" }));
  await assert.rejects(open(`${CDP}/settle`));
  assert.equal(sent, 0);
  await open(`${CDP}/settle`, { method: "POST" });
  assert.equal(sent, 1);
});

test("券: 購入画面の固定値がサーバーと同じ。違う条件には署名を求めない", async () => {
  const page = await import(new URL("../public/pass.js", import.meta.url).href);
  const offer = (over = {}) => btoa(JSON.stringify({ accepts: [{ scheme: "exact", network: BASE.network, amount: PASS.amount, asset: BASE.asset, payTo: PAY_TO, maxTimeoutSeconds: 60, ...over }] }));
  assert.equal(page.readOffer(offer()).payTo, PAY_TO);
  for (const bad of [{ amount: "2000000" }, { payTo: `0x${"e".repeat(40)}` }, { asset: `0x${"e".repeat(40)}` }, { network: "eip155:1" }]) assert.throws(() => page.readOffer(offer(bad)));
  assert.ok(readFileSync(`${import.meta.dirname}/../wrangler.toml`, "utf8").includes(`X402_PAY_TO = "${PAY_TO}"`));
});

test("公開: public/ の全部のファイルが、審査済みの一覧に載っている (公開の直前ではなく、ここで落とす)", async () => {
  const { checkPublicBoundary } = await import(new URL("../scripts/public-boundary.mjs", import.meta.url).href);
  checkPublicBoundary(`${import.meta.dirname}/..`);
});
