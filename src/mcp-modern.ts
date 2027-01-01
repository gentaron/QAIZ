/**
 * MCP 2026-07-28 (接続の記憶を持たない版) の決まり。
 *
 * 旧版 (initialize で始まる 2025-11-25 以前) も同じ入口で受け続ける。新旧は要求ごとに見分ける。
 * 仕様: https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/streamable-http
 */

export const MODERN_VERSIONS = ["2026-07-28"];
/** 一覧を相手が手元に持っていてよい時間。権利台帳で道具が止まることがあるので短くする */
export const LIST_TTL_MS = 5 * 60_000;

const META = "io.modelcontextprotocol/";
type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec => typeof v === "object" && v !== null && !Array.isArray(v);

function metaOf(msg: Rec): Rec {
  const params = isRec(msg.params) ? msg.params : {};
  return isRec(params._meta) ? params._meta : {};
}

/** 新しい版の要求か。版を日付で比べ、知らない未来の版も新しい側として断る */
export function isModern(msg: unknown, headers: Headers): msg is Rec {
  if (!isRec(msg) || msg.method === "initialize") return false;
  const header = headers.get("MCP-Protocol-Version") ?? "";
  return `${META}protocolVersion` in metaOf(msg) || msg.method === "server/discover"
    || (/^\d{4}-\d{2}-\d{2}$/.test(header) && header >= MODERN_VERSIONS[0]);
}

/** Mcp-Name は日本語などを =?base64?…?= で包んで届く。壊れていれば null */
function decodeHeader(value: string): string | null {
  const m = /^=\?base64\?(.*)\?=$/.exec(value);
  if (!m) return value;
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(Uint8Array.from(atob(m[1]), (c) => c.charCodeAt(0)));
  } catch { return null; }
}

export interface Refusal { status: number; code: number; message: string; data?: unknown }

/** 中身を動かす前の検査。ヘッダーと本文の食い違いを通すと、途中の装置と判断がずれる */
export function refuse(msg: Rec, headers: Headers): Refusal | null {
  const mismatch = (name: string): Refusal => ({ status: 400, code: -32020, message: `Header mismatch: ${name} is missing or does not match the body` });
  const invalid = (what: string): Refusal => ({ status: 400, code: -32602, message: `Invalid params: ${what}` });
  if (typeof msg.id !== "string" && !Number.isInteger(msg.id)) return { status: 400, code: -32600, message: "Invalid Request" };
  const meta = metaOf(msg);
  const version = meta[`${META}protocolVersion`];
  if (typeof version !== "string") return invalid(`_meta["${META}protocolVersion"] is required`);
  if (headers.get("MCP-Protocol-Version") !== version) return mismatch("MCP-Protocol-Version");
  if (!MODERN_VERSIONS.includes(version)) {
    return { status: 400, code: -32022, message: "Unsupported protocol version", data: { supported: MODERN_VERSIONS, requested: version } };
  }
  if (headers.get("Mcp-Method") !== msg.method) return mismatch("Mcp-Method");
  if (msg.method === "tools/call") {
    const name = headers.get("Mcp-Name");
    if (name === null || decodeHeader(name) !== (msg.params as Rec).name) return mismatch("Mcp-Name");
  }
  if (!isRec(meta[`${META}clientCapabilities`])) return invalid(`_meta["${META}clientCapabilities"] is required`);
  return null;
}

/** 新しい版で答えるメソッド。ほかは 404 で断る */
export const MODERN_METHODS = new Set(["server/discover", "tools/list", "tools/call"]);

/** 結果に、新しい版で必須になった印を付ける。一覧は鍵ごとに出し分けうるので private */
export function seal(method: string, result: Rec, serverInfo: unknown): Rec {
  return {
    resultType: "complete",
    ...result,
    ...(method === "tools/call" ? {} : { ttlMs: LIST_TTL_MS, cacheScope: "private" }),
    _meta: { ...(isRec(result._meta) ? result._meta : {}), [`${META}serverInfo`]: serverInfo },
  };
}

const LAN = /^(10\.\d+|192\.168|172\.(1[6-9]|2\d|3[01]))\.\d+\.\d+$/; // 家や職場の中だけで使うアドレス
/** ブラウザから来た要求の出どころ。https、手元のアプリ、家や職場の中の画面だけを通す。中身を守っているのは招待キー */
export function originAllowed(origin: string | null): boolean {
  if (origin === null) return true;
  try {
    const url = new URL(origin);
    if (["https:", "tauri:", "app:"].includes(url.protocol)) return true; // tauri: と app: は手元のデスクトップアプリ
    return url.protocol === "http:" && (["localhost", "127.0.0.1", "[::1]", "tauri.localhost"].includes(url.hostname) || LAN.test(url.hostname));
  } catch { return false; }
}
