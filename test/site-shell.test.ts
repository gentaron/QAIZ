import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DOCS, NAV, PAGES, build, stale } from "../scripts/site-shell.ts";

const pub = `${import.meta.dirname}/../public/`;
const read = (f: string) => readFileSync(pub + f, "utf8");

test("共通部分: 全ページの head・帯・フッターが生成元と一致し、資産のハッシュが新しい", () => {
  assert.deepEqual(stale(), [], "npm run export:shell で書き直す");
  // わざと壊した入力で検査が働くこと
  const html = read("almanac.html");
  assert.notEqual(build("almanac.html", html.replace('class="hq"', 'class="hq tall"')), html.replace('class="hq"', 'class="hq tall"'));
});

test("案内: 同じ行き先を 2 つ置かない。どのページでも行き先は同じ並び", () => {
  const bars = Object.keys(PAGES).map((f) => read(f).match(/<header class="hq">[\s\S]*?<\/header>/)![0].replace(/<details class="langs">[\s\S]*?<\/details>/, "").replace(/ aria-current="\w+"/g, ""));
  assert.equal(new Set(bars).size, 1);
  const hrefs = [...bars[0].matchAll(/href="([^"]+)"/g)].map((m) => m[1]);
  assert.equal(new Set(hrefs).size, hrefs.length);
  assert.equal(hrefs.length, NAV.length + 1);
  assert.equal(new Set(DOCS.map(([href]) => href)).size, DOCS.length);
});

test("画面: 全ページが 1 つの CSS だけを読み、横に動く欄を作らない", () => {
  for (const f of Object.keys(PAGES)) assert.equal(read(f).match(/rel="stylesheet"/g)?.length, 1, f);
  assert.doesNotMatch(read("site.css"), /overflow(-x)?\s*:\s*(auto|scroll)|scroll-snap/);
});

test("速さ: ハッシュ付きで参照する資産だけを長く保存させる", () => {
  const headers = read("_headers");
  const kept = [...headers.matchAll(/^\/(\S+)\n {2}Cache-Control: public, max-age=31536000, immutable/gm)].map((m) => m[1]);
  assert.ok(kept.includes("site.css"));
  const html = Object.keys(PAGES).map(read).join("\n");
  for (const f of kept.filter((n) => !n.startsWith("fonts/"))) {
    assert.ok(html.includes(`/${f}?v=`), f);
    assert.doesNotMatch(html, new RegExp(`"/${f.replace(".", "\\.")}"`), `${f} をハッシュなしで参照している`);
  }
});

test("幕開き: 全ページが描く前に読み、地の色を OS の起動画面と合わせ、動きを減らす設定と通常の閲覧では出さない", () => {
  const read = (f: string) => readFileSync(`${import.meta.dirname}/../public/${f}`, "utf8");
  for (const f of Object.keys(PAGES)) { const head = read(f).split("</head>")[0], tag = head.match(/<script src="\/intro\.js\?v=[0-9a-f]+"><\/script>/); assert.ok(tag, f); assert.equal(head.indexOf("<script"), tag.index, `${f}: 最初に読む`); }
  const back = JSON.parse(read("manifest.webmanifest")).background_color, css = read("site.css"), js = read("intro.js");
  assert.ok(css.match(/\.intro i\{[^}]*\}/)![0].includes(`background:${back}`));
  assert.match(js, /prefers-reduced-motion:reduce/); assert.match(js, /was === "play" \|\| \(app && !was\)/); assert.match(js, /setTimeout\(end, 3500\)/);
});
