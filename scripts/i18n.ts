/**
 * 日本語のページから、10 の言葉のページを書き出す (public/<言語>/*.html と public/i18n/<言語>.js)。
 *
 * 訳は scripts/i18n/<言語>.json に「日本語の文 → その言葉の文」で持つ。1 つでも訳が欠けていたら書き出さずに止まるので、
 * 日本語のページを直したら、訳も同じ変更で直すことになる。
 *   node scripts/i18n.ts           書き出す (npm run export:shell が続けて呼ぶ)
 *   node scripts/i18n.ts --missing 足りない訳の一覧
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { TEXTS } from "../public/question.mjs";
import { LANGS, WORLD, asset, menu } from "./site-shell.ts";

const here = path.dirname(fileURLToPath(import.meta.url)), pub = path.resolve(here, "..", "public");
export const OTHERS = Object.keys(LANGS).filter((l) => l !== "ja");
const JA = /[ぁ-んァ-ヶ一-龠々]/;
const read = (f: string) => readFileSync(path.join(pub, f), "utf8");
export const words = (lang: string): Record<string, string> => JSON.parse(readFileSync(path.join(here, "i18n", `${lang}.json`), "utf8"));

/** 日本語の資料だけでできている部分は、ほかの言葉のページから外す */
const DROP = ["reference-history", "observations", "market-observations", "one-question", "source-directory"];
/** 購入と細かい接続手順は日本語のページで行う。ほかの言葉には、値段と手順の要点と、その案内だけを置く */
const BUY = `<section class="sec" aria-labelledby="start">
  <h2 id="start">はじめ方</h2>
  <ol class="guide">
    <li><h3>100回分を1 USDCで買う</h3><p>Baseのネットワークで支払います。有効期間は365日。自動更新はありません。</p></li>
    <li><h3>専用のURLを、自分のAIに貼る</h3><p>AIの設定で「MCP」「コネクタ」「外部ツール」のどれかを探します。種類は Streamable HTTP、認証は「なし」。</p></li>
    <li><h3>ふだんの言葉で聞く</h3><p>答えは日本語の部品で返りますが、AIがあなたの言葉に直して答えます。</p></li>
  </ol>
  <p class="small">購入の画面と利用規約は、いまは日本語だけです。規約を読めるときだけ買ってください。送金は取り消せません。</p>
  <p class="jump"><a href="/pass#buy" hreflang="ja">購入の画面へ（日本語）</a></p>
  <p class="small">出典: SEC EDGAR、FRB H.15、BLS、ECB statistics、The World Bank (CC BY 4.0)、endoflife.date (MIT)、OSV.dev (CC BY 4.0)。どれも発表元のサイトで無料で見られます。QAIZは各運営元と提携していません。</p>
</section>
`;

export function base(file: string): string {
  let html = read(file);
  if (file === "index.html") {
    for (const id of DROP) { const n = html.length; html = html.replace(new RegExp(`\\n  <section id="${id}"[\\s\\S]*?\\n  </section>\\n`), "\n"); if (html.length === n) throw new Error(`外す部分が無い: ${id}`); }
    html = html.replace(/\n  <a id="next-event"[\s\S]*?<\/a>\n/, "\n").replace(/\n  <details class="sec tool">[\s\S]*?\n  <\/details>\n/, "\n").replace(/\n<script src="\/inflation-panel[^\n]*/, "");
  }
  if (file === "pass.html") html = html.slice(0, html.indexOf('<section class="sec" aria-labelledby="worth">')) + BUY + html.slice(html.indexOf("</main>"));
  if (html.includes("<!--")) throw new Error(`${file}: 注釈は置かない (訳せない)`);
  return html.replace(/\n<script src="\/pass\.js[^\n]*/, "").replace(/<a href="\/almanac"[^>]*>[^<]*<\/a>/, "");
}
/** 文字の部分と、読み上げ・共有に出る属性だけを取り出して置き換える。タグと URL には触らない */
function each(html: string, f: (text: string) => string): string {
  return html.replace(/(<[^>]+>)|([^<]+)/g, (_, tag, text) => {
    if (text) return JA.test(text) ? text.replace(/^(\s*)([\s\S]*?)(\s*)$/, (_m: string, a: string, t: string, b: string) => a + f(t) + b) : text;
    return tag.replace(/\b(content|aria-label|placeholder|alt)="([^"]*)"/g, (m: string, k: string, v: string) => (JA.test(v) ? `${k}="${f(v)}"` : m));
  });
}
const noMenu = (html: string) => html.replace(/<details class="langs">[\s\S]*?<\/details>/, "<!--menu-->");
/** スクリプトが t("…") で出す文 */
export function spoken(): string[] {
  const js = read("site.js") + read("question-page.mjs") + read("question-home.mjs");
  return [...new Set([...[...js.matchAll(/\bt\("((?:[^"\\]|\\.)*)"/g)].map((m) => JSON.parse(`"${m[1]}"`) as string), ...TEXTS])];
}
export function wanted(): string[] {
  const out = new Set<string>();
  for (const f of WORLD) each(noMenu(base(f)), (t) => { out.add(t); return t; });
  for (const t of spoken()) out.add(t);
  return [...out];
}
export function translate(file: string, lang: string, w = words(lang)): string {
  const html = each(noMenu(base(file)), (t) => { if (!Object.hasOwn(w, t)) throw new Error(`${lang}: 訳が無い「${t}」`); return w[t]; })
    .replace('<html lang="ja">', `<html lang="${lang}"${lang === "ar" ? ' dir="rtl"' : ""}>`)
    .replace(/href="\/(question|pass|labs|)"/g, (_, p) => `href="/${lang}/${p}"`)
    .replace(/(<meta property="og:url" content="https:\/\/minaeureka\.fyi)\//, `$1/${lang}/`)
    .replace("<!--menu-->", menu(file, lang));
  return html.replace(/\n<script src="\/site\.js/, `\n<script src="${asset(`i18n/${lang}.js`)}" defer></script>$&`);
}
export const script = (lang: string, w = words(lang)) => `globalThis.QAIZ_WORDS=${JSON.stringify(Object.fromEntries(spoken().map((t) => [t, w[t]])))};\n`;

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.includes("--missing")) console.log(JSON.stringify(wanted(), null, 1));
  else for (const lang of OTHERS) {
    mkdirSync(path.join(pub, "i18n"), { recursive: true }); mkdirSync(path.join(pub, lang), { recursive: true });
    writeFileSync(path.join(pub, "i18n", `${lang}.js`), script(lang));
    for (const f of WORLD) writeFileSync(path.join(pub, lang, f), translate(f, lang));
  }
}
