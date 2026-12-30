import { activeRegistry, featureCleared } from "../compliance/rights.ts";
import type { RightsRegistry } from "../compliance/rights.ts";
import type { Env } from "../types.ts";
import { cdpAuthorizer } from "./cdp.ts";

/**
 * MCP の回数券。x402 v2 (exact / EIP-3009) で 1 USDC を受け取り、100 回使える鍵を渡す。
 *
 * - 売るのは、権利台帳の features["commerce:mcp-passes"] を所有者が cleared にし、受取先と CDP の鍵が揃ったときだけ
 * - 受け取るのは Base の USDC だけ。チェーン・トークン・値段は定数で、環境変数からは変えられない
 * - 秘密鍵を持たない。署名の検証と送金は CDP が行う。順番は 検証 → 予約 → 送金 → 鍵を有効にする
 * - 送金の結果が分からないときは失敗と決めつけず、「もう一度払わないで」と返す
 * - 鍵そのものは保存しない (ハッシュだけ)。同じ支払いを出し直せば、同じ鍵をもう一度渡す
 */

export const PASS = { calls: 100, amount: "1000000", price: "1 USDC", days: 365 } as const;
export const FEATURE = "commerce:mcp-passes";
export const CDP = "https://api.cdp.coinbase.com/platform/v2/x402";
/** 値は公式の @x402/evm 2.35.0 と同じ */
export const BASE = { network: "eip155:8453", asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", name: "USD Coin", version: "2", maxTimeoutSeconds: 60 } as const;
const KEY = /^qp_[A-Za-z0-9_-]{43}$/;
const REDELIVERY_MS = 24 * 3_600_000;
const MAX_HEADER = 8_190;
const SKEW = 30;

interface LedgerRecord { state: "pending" | "settled" | "unknown"; proof: string; order: string; at: number; transaction?: string }
interface PassRecord { calls: number; used: number; expiresAt: number }

const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
const sha = async (s: string) => hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));
const same = (a: unknown, b: string) => typeof a === "string" && a.toLowerCase() === b.toLowerCase();
const toHeader = (v: unknown) => btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify(v))));

/* ---------- 保存 (市場データとは別の Durable Object) ---------- */

async function rpc(env: Env, body: Record<string, unknown>): Promise<any> {
  const res = await env.STORE.get(env.STORE.idFromName("mcp-pay")).fetch("https://store/rpc", { method: "POST", body: JSON.stringify(body) });
  if (!res.ok) throw new Error(`pay store ${res.status}`);
  return res.json();
}

/** 支払いの番号から鍵を作る。保存しなくても、同じ支払いには同じ鍵を渡せる */
async function passKey(env: Env, id: string): Promise<string> {
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(env.MCP_OWNER_KEY!.trim()), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(`qaiz-pass:v1:${id}`)));
  return `qp_${btoa(String.fromCharCode(...mac)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")}`;
}

export const looksLikePass = (key: string) => KEY.test(key);

/** 回数券から calls 回を引く。足りなければ 1 回も引かずに断る */
export async function drawPass(env: Env, key: string, calls: number, now = Date.now()): Promise<{ ok: boolean; left: number; reason?: "unknown" | "expired" | "empty" }> {
  return rpc(env, { op: "draw", key: `pass:${await sha(key)}`, cost: calls, now });
}
const seen = new Set<string>();
/** 買った鍵か (残りがあるかは問わない)。確かめた鍵はこの実行環境で覚え、保存先への往復を 1 回減らす */
export async function passExists(env: Env, key: string): Promise<boolean> {
  const id = await sha(key);
  if (seen.has(id)) return true;
  if ((await rpc(env, { op: "get", key: `pass:${id}` })).value === null) return false;
  if (seen.size > 5_000) seen.clear();
  seen.add(id);
  return true;
}

/* ---------- 販売 ---------- */

export function salesBlockers(env: Env, reg: RightsRegistry = activeRegistry()): string[] {
  return [
    ...(featureCleared(reg, FEATURE) ? [] : ["所有者の販売確認 (権利台帳 commerce:mcp-passes)"]),
    ...(/^0x(?!0{40}$)[0-9a-fA-F]{40}$/.test(env.X402_PAY_TO ?? "") ? [] : ["受取先のアドレス"]),
    ...(env.CDP_API_KEY_ID && env.CDP_API_KEY_SECRET ? [] : ["決済事業者の鍵"]),
    ...((env.MCP_OWNER_KEY ?? "").trim().length >= 24 ? [] : ["所有者の鍵"]),
  ];
}

function requirements(env: Env) {
  return { scheme: "exact", network: BASE.network, amount: PASS.amount, asset: BASE.asset, payTo: env.X402_PAY_TO!, maxTimeoutSeconds: BASE.maxTimeoutSeconds, extra: { name: BASE.name, version: BASE.version } };
}

function reply(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: {
    "Content-Type": "application/json; charset=utf-8", "Cache-Control": "private, no-store", "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "Content-Type, PAYMENT-SIGNATURE", "Access-Control-Allow-Methods": "GET, OPTIONS",
    "Access-Control-Expose-Headers": "PAYMENT-REQUIRED, PAYMENT-RESPONSE", ...headers,
  } });
}

const UINT = /^\d{1,30}$/;
/** 署名の中身が、こちらの出した条件とぴったり同じか。違えば理由 */
function mismatch(p: any, want: ReturnType<typeof requirements>, now: number): string | null {
  const a = p?.accepted, z = p?.payload?.authorization;
  if (p?.x402Version !== 2 || !a || !z || !/^0x(?:[0-9a-fA-F]{2}){1,2048}$/.test(p.payload.signature ?? "")) return "invalid_payload";
  if (a.scheme !== want.scheme || a.network !== want.network || a.amount !== want.amount || !same(a.asset, want.asset) || !same(a.payTo, want.payTo) || a.maxTimeoutSeconds !== want.maxTimeoutSeconds) return "accepted_mismatch";
  if (!/^0x[0-9a-fA-F]{40}$/.test(z.from ?? "") || !/^0x[0-9a-fA-F]{64}$/.test(z.nonce ?? "") || ![z.value, z.validAfter, z.validBefore].every((x) => typeof x === "string" && UINT.test(x))) return "invalid_payload";
  if (!same(z.to, want.payTo)) return "recipient_mismatch";
  if (z.value !== want.amount) return "value_mismatch";
  const s = BigInt(Math.floor(now / 1000));
  if (BigInt(z.validAfter) > s) return "not_yet_valid";
  if (BigInt(z.validBefore) <= s) return "expired";
  if (BigInt(z.validBefore) > s + BigInt(want.maxTimeoutSeconds + SKEW)) return "validity_too_long";
  return null;
}

/** GET /api/pass — 払っていなければ 402 と条件、払えば鍵を返す */
export async function handlePass(request: Request, env: Env, now: () => number = Date.now): Promise<Response> {
  try { return await sell(request, env, now); }
  // ここへ来るのは送金の前の失敗だけ。送金の後の失敗は sell の中で応答にする
  catch { return reply(503, { error: "temporarily_unavailable", charged: false }); }
}

async function sell(request: Request, env: Env, now: () => number): Promise<Response> {
  if (request.method === "OPTIONS") return reply(204, null);
  if (request.method !== "GET") return reply(405, { error: "GET only" });
  const origin = new URL(request.url).origin;
  const blockers = salesBlockers(env);
  if (blockers.length) return reply(451, { error: "not_for_sale", charged: false, blockers });

  const want = requirements(env);
  const payRequired = (error: string) => reply(402, { error, charged: false, price: PASS.price, calls: PASS.calls }, {
    "PAYMENT-REQUIRED": toHeader({ x402Version: 2, error, resource: { url: `${origin}/api/pass`, description: `QAIZ MCP pass: ${PASS.calls} tool calls, valid ${PASS.days} days`, mimeType: "application/json" }, accepts: [want] }),
  });
  const header = request.headers.get("PAYMENT-SIGNATURE");
  if (!header) return payRequired("PAYMENT-SIGNATURE header is required");
  if (header.length > MAX_HEADER) return reply(400, { error: "payment_header_too_large", charged: false });
  let payment: any;
  try { payment = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(header), (c) => c.charCodeAt(0)))); }
  catch { return reply(400, { error: "invalid_payment_header", charged: false }); }
  const auth = payment?.payload?.authorization;
  if (!auth || typeof auth.from !== "string" || typeof auth.nonce !== "string") return payRequired("invalid_payload");

  const id = await sha([want.network, want.asset, auth.from, auth.nonce].join(":").toLowerCase());
  const ledgerKey = `pay:${id}`, proof = await sha(header), order = `qp_${id.slice(0, 20)}`;
  const unresolved = () => reply(503, { error: "settlement_unconfirmed", charged: "unknown", order, message: "Do not pay again. Contact us with this order number." });
  /** 鍵を有効にして渡す。何度呼んでも、増えも減りもしない */
  const deliver = async (rec: LedgerRecord) => {
    const key = await passKey(env, id);
    const pass: PassRecord = { calls: PASS.calls, used: 0, expiresAt: rec.at + PASS.days * 86_400_000 };
    await rpc(env, { op: "putIfAbsent", key: `pass:${await sha(key)}`, value: pass });
    return reply(200, { key, calls: PASS.calls, expiresAt: new Date(pass.expiresAt).toISOString(), mcp: `${origin}/api/mcp?key=${key}`, order, transaction: rec.transaction }, {
      "PAYMENT-RESPONSE": toHeader({ success: true, transaction: rec.transaction, network: want.network }),
    });
  };

  const known = (await rpc(env, { op: "get", key: ledgerKey })).value as LedgerRecord | null;
  if (known) {
    if (known.proof !== proof) return reply(409, { error: "payment_already_used", charged: false });
    if (known.state === "unknown") return unresolved();
    if (known.state === "pending") return reply(409, { error: "payment_in_progress", order });
    return now() - known.at > REDELIVERY_MS ? reply(409, { error: "payment_already_used", order }) : deliver(known);
  }
  const wrong = mismatch(payment, want, now());
  if (wrong) return payRequired(wrong);

  const authorize = await cdpAuthorizer(env.CDP_API_KEY_ID, env.CDP_API_KEY_SECRET, now);
  if (!authorize) return reply(503, { error: "payment_unavailable", charged: false });
  const ask = async (path: "verify" | "settle") => {
    const res = await fetch(`${CDP}/${path}`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: await authorize("POST", `${CDP}/${path}`) }, body: JSON.stringify({ x402Version: 2, paymentPayload: payment, paymentRequirements: want }), signal: AbortSignal.timeout(path === "settle" ? 25_000 : 8_000) });
    if (res.status >= 500 || [401, 403, 429].includes(res.status)) throw new Error(`facilitator ${path} ${res.status}`);
    return res.json() as Promise<any>;
  };
  let verdict: any;
  try { verdict = await ask("verify"); } catch { return reply(503, { error: "verification_unavailable", charged: false }); }
  if (verdict?.isValid !== true) return payRequired(typeof verdict?.invalidReason === "string" ? verdict.invalidReason.slice(0, 80) : "invalid_payment");

  const pending: LedgerRecord = { state: "pending", proof, order, at: now() };
  if (!(await rpc(env, { op: "putIfAbsent", key: ledgerKey, value: pending })).written) return reply(409, { error: "payment_in_progress", order });

  let settled: any = null;
  try { settled = await ask("settle"); } catch { /* 送金の後に応答だけ失われたかもしれない。失敗と決めつけない */ }
  if (settled?.success === true && settled.network === want.network && /^0x[0-9a-fA-F]{64}$/.test(settled.transaction ?? "")) {
    const done: LedgerRecord = { ...pending, state: "settled", at: now(), transaction: settled.transaction };
    try {
      await rpc(env, { op: "put", key: ledgerKey, value: done });
      return await deliver(done);
    } catch {
      return reply(503, { error: "paid_but_not_delivered", charged: true, order, transaction: done.transaction, message: "Do not pay again. Retry with the same PAYMENT-SIGNATURE, or contact us with this order number." });
    }
  }
  // 取引番号が空だと確かめられた失敗だけを「送金されていない」とみなし、やり直せるようにする
  if (settled?.success === false && settled.transaction === "" && settled.errorReason !== "unexpected_settle_error") {
    await rpc(env, { op: "delete", key: ledgerKey }).catch(() => {});
    return payRequired(String(settled.errorReason ?? "settlement_failed").slice(0, 80));
  }
  await rpc(env, { op: "put", key: ledgerKey, value: { ...pending, state: "unknown", transaction: settled?.transaction || undefined } }).catch(() => {});
  return unresolved();
}
