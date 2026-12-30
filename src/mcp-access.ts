import { looksLikePass, passExists } from "./pay/pass.ts";
import type { Env } from "./types.ts";

/**
 * MCP の入口の鍵と、月ごとの無料枠。
 *
 * - 鍵が無い要求は、保存領域にも道具にも触れる前に 401 で返す。鍵が 1 本も登録されていなければ誰も通さない
 * - 招待キーは 3 本まで (名前の数で決まる)。1 本ずつ消して止められる
 * - 数えるのは tools/call だけ。接続や道具一覧は数えない
 * - 招待キーが上限を超えたら断る。続きは回数券 (src/pay/pass.ts) で使える。料金の考え方は docs/mcp-access.md
 * - 回数券の鍵 (qp_…) は、買った記録があるものだけ通す
 */

/** 1 本あたり、1 か月に無料で道具を呼べる回数 */
export const FREE_CALLS_PER_MONTH = 30;
const MIN_KEY_LENGTH = 24;
const GUESTS = ["MCP_GUEST_1", "MCP_GUEST_2", "MCP_GUEST_3"] as const;

export interface Caller {
  id: "owner" | "pass" | (typeof GUESTS)[number];
  /** 月の上限。null なら無制限 */
  limit: number | null;
  /** 回数券の鍵。回数を引くときに使う */
  key?: string;
}

async function digest(text: string): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
}

/** 長さも一致位置も漏らさないよう、ハッシュ同士を最後まで比べる */
function same(a: Uint8Array, b: Uint8Array): boolean {
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

/** Claude / ChatGPT のコネクタはヘッダを付けられないことがあるので、?key= も受ける */
function presented(request: Request): string {
  const bearer = /^Bearer\s+(\S+)$/i.exec(request.headers.get("Authorization") ?? "")?.[1];
  return bearer ?? new URL(request.url).searchParams.get("key") ?? "";
}

export async function identify(request: Request, env: Env): Promise<Caller | null> {
  const given = presented(request);
  if (given.length < MIN_KEY_LENGTH) return null;
  const hash = await digest(given);
  const matches = async (key: string | undefined) => {
    const known = (key ?? "").trim();
    return known.length >= MIN_KEY_LENGTH && same(hash, await digest(known));
  };
  if (await matches(env.MCP_OWNER_KEY)) return { id: "owner", limit: null };
  for (const id of GUESTS) if (await matches(env[id])) return { id, limit: FREE_CALLS_PER_MONTH };
  if (looksLikePass(given) && await passExists(env, given)) return { id: "pass", limit: null, key: given };
  return null;
}

export interface Usage { ok: boolean; used: number; limit: number }

/** 今月の利用に calls 回を足す。上限を超えるなら足さずに断る。月は UTC で切り替わる */
export async function spend(env: Env, caller: Caller, calls: number, now = Date.now()): Promise<Usage> {
  const limit = caller.limit ?? Number.MAX_SAFE_INTEGER;
  const key = `mcp-use:${new Date(now).toISOString().slice(0, 7)}:${caller.id}`;
  // 市場データの保存先とは別の実体で数える。片方の混雑をもう片方へ持ち込まない
  const res = await env.STORE.get(env.STORE.idFromName("mcp-meter")).fetch("https://store/rpc", {
    method: "POST",
    body: JSON.stringify({ op: "spend", key, cost: calls, limit }),
  });
  if (!res.ok) throw new Error(`meter ${res.status}`);
  const { ok, used } = (await res.json()) as { ok: boolean; used: number };
  return { ok, used, limit };
}

export function unauthorized(): Response {
  return new Response(JSON.stringify({ error: "この MCP には鍵が要ります。回数券は /pass へ。" }), {
    status: 401,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "Access-Control-Allow-Origin": "*" },
  });
}
