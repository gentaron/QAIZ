/**
 * 封印ページ。URL そのものが鍵になっているページを返す。
 *
 * このリポジトリは公開なので、ただリンクを張らないだけではファイル名から見つかる。
 * そこで public/sealed/ には暗号化した中身だけを置く。URL の合言葉 (130 ビットの乱数) から
 * 保管名と鍵の両方を導くので、リポジトリを読んでも中身も URL も分からない。
 * 合言葉はコード・コミット・ログのどこにも書かない。作るのは scripts/sealed-page.ts。
 *
 * 保管形式: iv (12 バイト) + AES-256-GCM(1 行目 = JSON {script, style} の CSP ハッシュ, 2 行目以降 = HTML)
 */
const ROUTE = /^\/x\/([a-z2-7]{26})\/?$/;
const HASH = /^sha256-[A-Za-z0-9+/]{43}=$/;
const enc = new TextEncoder();

async function digest(label: string, token: string): Promise<ArrayBuffer> {
  return crypto.subtle.digest("SHA-256", enc.encode(`${label}\0${token}`));
}

export async function sealedId(token: string): Promise<string> {
  return [...new Uint8Array(await digest("id", token))].slice(0, 16).map((b) => b.toString(16).padStart(2, "0")).join("");
}

function csp(script: string[], style: string[]): string {
  const list = (xs: string[]) => xs.filter((x) => HASH.test(x)).map((x) => `'${x}'`).join(" ") || "'none'";
  return `default-src 'none'; script-src ${list(script)}; style-src ${list(style)}; img-src data:; font-src data:; `
    + "base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
}

/** 封印ページの URL でなければ、または合言葉が違えば null (呼び出し側がふつうの 404 を返す) */
export async function sealedPage(request: Request, assets: { fetch(r: Request): Promise<Response> }): Promise<Response | null> {
  if (request.method !== "GET" && request.method !== "HEAD") return null;
  const url = new URL(request.url);
  const token = ROUTE.exec(url.pathname)?.[1];
  if (!token) return null;
  const id = await sealedId(token);
  const stored = await assets.fetch(new Request(`${url.origin}/sealed/${id}.bin`));
  if (!stored.ok) return null;
  try {
    const box = new Uint8Array(await stored.arrayBuffer());
    const key = await crypto.subtle.importKey("raw", await digest("key", token), "AES-GCM", false, ["decrypt"]);
    const plain = new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: box.slice(0, 12), additionalData: enc.encode(id) }, key, box.slice(12)));
    const cut = plain.indexOf(10);
    const meta = JSON.parse(new TextDecoder().decode(plain.subarray(0, cut))) as { script: string[]; style: string[] };
    return new Response(request.method === "HEAD" ? null : plain.slice(cut + 1), {
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Content-Security-Policy": csp(meta.script, meta.style),
        "Cache-Control": "private, no-store",
        "X-Robots-Tag": "noindex, nofollow, noarchive, nosnippet, noimageindex",
        // 外へ出るときに、秘密の URL を相手に渡さない
        "Referrer-Policy": "no-referrer",
        "X-Content-Type-Options": "nosniff",
        "X-Frame-Options": "DENY",
        "Cross-Origin-Opener-Policy": "same-origin",
        "Permissions-Policy": "accelerometer=(self), gyroscope=(self), camera=(), geolocation=(), microphone=(), payment=(), usb=()",
      },
    });
  } catch {
    // 合言葉は出さない
    console.error("sealed page could not be opened", id);
    return null;
  }
}
