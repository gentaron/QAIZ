import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, existsSync } from "node:fs";
import { sealedId, sealedPage } from "../src/sealed.ts";
import { idOf, newToken, open, seal } from "../scripts/sealed-page.ts";

const html = "<!doctype html><style>p{color:red}</style><p>中身</p><script>1+1</script>";
const token = newToken();
const box = seal(html, token);
const store = (files: Record<string, Buffer>) => ({
  fetch: async (r: Request) => {
    const f = files[new URL(r.url).pathname];
    return f ? new Response(new Uint8Array(f)) : new Response("not found", { status: 404 });
  },
});
const assets = store({ [`/sealed/${idOf(token)}.bin`]: box });
const get = (p: string, a = assets, method = "GET") => sealedPage(new Request("https://example.test" + p, { method }), a);

test("封印ページ: 正しい URL だけが中身を返し、検索にも参照元にも出さない", async () => {
  assert.equal(await sealedId(token), idOf(token));
  const r = await get("/x/" + token);
  assert.ok(r);
  assert.equal(await r.text(), html);
  assert.match(r.headers.get("x-robots-tag") ?? "", /noindex/);
  assert.equal(r.headers.get("referrer-policy"), "no-referrer");
  assert.match(r.headers.get("cache-control") ?? "", /no-store/);
  const csp = r.headers.get("content-security-policy") ?? "";
  assert.match(csp, /script-src 'sha256-/);
  assert.ok(!csp.includes("unsafe"));
  assert.equal(open(box, token), html);
});

test("封印ページ: 違う合言葉・形の崩れた URL・書き込みは、ふつうの 404 に落ちる", async () => {
  for (const p of ["/x/" + newToken(), "/x/", "/x/short", "/x/" + token.toUpperCase(), "/x/" + token + "/a", "/sealed/" + idOf(token)]) assert.equal(await get(p), null, p);
  assert.equal(await get("/x/" + token, assets, "POST"), null);
});

test("封印ページ: 壊れた中身・別の鍵で封じた中身は開かない (わざと壊した入力)", async () => {
  const broken = Buffer.from(box); broken[40] = broken[40]! ^ 1;
  assert.equal(await get("/x/" + token, store({ [`/sealed/${idOf(token)}.bin`]: broken })), null);
  assert.equal(await get("/x/" + token, store({ [`/sealed/${idOf(token)}.bin`]: seal(html, newToken()) })), null);
});

test("封印ページ: 公開しているファイルのどこにも /x/ の URL も保管名も出てこない", () => {
  const root = import.meta.dirname + "/../public";
  const ids = existsSync(root + "/sealed") ? readdirSync(root + "/sealed").map((f) => f.replace(/\.bin$/, "")) : [];
  for (const f of readdirSync(root, { recursive: true }) as string[]) {
    if (!/\.(html|m?js|json|css|webmanifest)$|_headers$/.test(f)) continue;
    const s = readFileSync(`${root}/${f}`, "utf8");
    assert.doesNotMatch(s, /\/x\/[a-z2-7]{26}|\/sealed\//, f);
    for (const id of ids) assert.ok(!s.includes(id), f);
  }
});
