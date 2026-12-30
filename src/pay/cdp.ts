/** CDP (決済の検証と送金をする事業者) への要求に付ける短命の署名。鍵は wrangler secret からだけ読み、エラーにも出さない */
const b64url = (v: Uint8Array | string) => {
  const bytes = typeof v === "string" ? new TextEncoder().encode(v) : v;
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};

export type Authorize = (method: string, url: string) => Promise<string>;

/** 鍵が無い・読めないなら null。呼ぶ側は販売を開けない。対応するのは CDP の既定の Ed25519 だけ */
export async function cdpAuthorizer(id: string | undefined, secret: string | undefined, now: () => number = Date.now): Promise<Authorize | null> {
  if (!id || !secret) return null;
  let key: CryptoKey;
  try {
    const raw = Uint8Array.from(atob(secret.trim()), (c) => c.charCodeAt(0));
    if (raw.length !== 64) return null;
    key = await crypto.subtle.importKey("jwk", { kty: "OKP", crv: "Ed25519", d: b64url(raw.subarray(0, 32)), x: b64url(raw.subarray(32)) }, { name: "Ed25519" }, false, ["sign"]);
  } catch { return null; }
  return async (method, url) => {
    const { host, pathname } = new URL(url);
    const iat = Math.floor(now() / 1000);
    const nonce = [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, "0")).join("");
    const body = `${b64url(JSON.stringify({ alg: "EdDSA", kid: id, typ: "JWT", nonce }))}.${b64url(JSON.stringify({ sub: id, iss: "cdp", uris: [`${method} ${host}${pathname}`], iat, nbf: iat, exp: iat + 120 }))}`;
    const signature = await crypto.subtle.sign({ name: "Ed25519" }, key, new TextEncoder().encode(body));
    return `Bearer ${body}.${b64url(new Uint8Array(signature))}`;
  };
}
