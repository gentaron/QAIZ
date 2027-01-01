/**
 * 全ページの共通部分 (head・上の帯・資料の案内・下の帯) を 1 か所から書き出す。
 *
 * ページごとに手で書くと、読む CSS や帯の高さが少しずつずれ、移動のたびに画面が動く。
 * CSS と JS の参照には中身のハッシュを付ける (public/_headers で長く保存させるため)。
 *
 *   node scripts/site-shell.ts          書き直す
 *   node scripts/site-shell.ts --check  古ければ失敗する (test/site-shell.test.ts も同じ検査)
 */
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const pub = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "public");
const ORIGIN = "https://minaeureka.fyi";
const HOME = "HRCL | Hyper Red Cloud Labs";
interface Card { title: string; description: string; url: string }
interface Page { here?: string; doc?: string; lab?: boolean; noindex?: boolean; title: string; description: string; card?: Card; scripts?: string[] }
const card = (title: string, description: string, url: string): Card => ({ title, description, url });

export const PAGES: Record<string, Page> = {
  "index.html": { here: "/", title: HOME, description: "米国企業の決算、金利、物価、為替を、発表元の数字で。AI につなぐ道具 QAIZ。Hyper Red Cloud Labs (HRCL)。", card: card(HOME, "米国企業の決算、金利、物価、為替を、発表元の数字で。AI につなぐ道具 QAIZ。Hyper Red Cloud Labs (HRCL)。", "/"), scripts: ["site.js", "question-home.mjs", "inflation-panel.mjs"] },
  "labs.html": { here: "/labs", lab: true, title: "Hyper Red Cloud Labs", description: "ひとりとAIで、まだ無いものをつくる研究所。QAIZ・Genesis Vault・CELINT。", card: card(HOME, "ひとりとAIで、まだ無いものをつくる研究所。", "/labs"), scripts: ["site.js", "labs.js"] },
  "question.html": { here: "/question", title: "問い | HRCL", description: "本当にあった変な話から、自分に返ってくる問いをひとつ。とっておくと、問いどうしが網になります。", card: card("変な話から、問いをひとつ | HRCL", "とっておくと、問いどうしが網になります。", "/question"), scripts: ["site.js", "question-page.mjs"] },
  "almanac.html": { here: "/almanac", title: "予定 | HRCL", description: "公的機関がこれから出す経済の公表予定と、天文計算による暦。", scripts: ["site.js"] },
  "pass.html": { here: "/pass", noindex: true, title: "回数券 | HRCL", description: "AI に、株と経済の数字、ソフトのサポート終了日と不具合を 1 行で渡す QAIZ の MCP。", card: card("HRCL | QAIZ MCP 回数券", "AI に、株と経済の数字を出典つきで渡す。100回 1 USDC。", "/pass"), scripts: ["site.js", "pass.js"] },
  "methodology.html": { doc: "/methodology", title: "方法論 | HRCL", description: "QAIZ が研究で守っている規律: 未来の情報を使わない、欠損を 0 で埋めない、出所を開示する、検証できたものだけを語る。" },
  "philosophy.html": { doc: "/philosophy", title: "考え方 | HRCL", description: "自然・自由・慈愛・智慧・実践。東西の思想を統合した八つの人生哲学。" },
  "rights.html": { doc: "/rights", title: "権利台帳 | HRCL", description: "QAIZのデータ源ごとの利用条件と、各APIの公開状況。", scripts: ["site.js"] },
  "legal/index.html": { doc: "/legal/", title: "規約 | HRCL", description: "QAIZ の利用規約、プライバシーポリシー、免責、訂正・削除の依頼先。" },
  "legal/terms.html": { doc: "/legal/", title: "利用規約 | HRCL", description: "QAIZ の利用規約。" },
  "legal/privacy.html": { doc: "/legal/", title: "プライバシーポリシー | HRCL", description: "QAIZ のプライバシーポリシー。" },
  "legal/disclaimer.html": { doc: "/legal/", title: "免責・AI の利用 | HRCL", description: "投資助言ではないこと、利益相反、AI の利用について。" },
  "legal/contact.html": { doc: "/legal/", title: "訂正・削除の依頼 | HRCL", description: "訂正・削除・権利侵害の申し立ての窓口。" },
};
/** 行き先は 4 つだけ。ラボ (トップ) は左の HRCL の印が受け持ち、同じ行き先を 2 つ置かない */
export const NAV: [string, string][] = [["/question", "問い"], ["/", "市場"], ["/almanac", "予定"], ["/pass", "AIにつなぐ"]];
export const DOCS: [string, string][] = [["/methodology", "方法論"], ["/philosophy", "考え方"], ["/rights", "権利台帳"], ["/legal/", "規約"]];

/** 日本語のほかに出す言葉。話者の多い順の 10 (ウルドゥー語の代わりにインドネシア語)。訳は scripts/i18n/<言語>.json */
export const LANGS: Record<string, string> = { ja: "日本語", en: "English", zh: "中文", hi: "हिन्दी", es: "Español", ar: "العربية", fr: "Français", bn: "বাংলা", pt: "Português", ru: "Русский", id: "Bahasa Indonesia" };
/** ほかの言葉でも出すページ。それ以外のページから切り替えると、その言葉の市場へ行く */
export const WORLD = ["index.html", "question.html", "pass.html", "labs.html"];
const way = (file: string, lang: string) => { const f = WORLD.includes(file) ? file : "index.html", at = f === "index.html" ? "" : f.replace(".html", ""); return lang === "ja" ? `/${at}` : `/${lang}/${at}`; };
/** ことばの切り替え。今いる言葉には行き先を付けず、印だけにする */
export const menu = (file: string, lang: string) => `<details class="langs"><summary aria-label="Language"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c5 5 5 13 0 18M12 3c-5 5-5 13 0 18"/></svg></summary><div>${Object.entries(LANGS).map(([l, name]) => `<a href="${way(file, l)}" hreflang="${l}" lang="${l}"${l === lang ? ' aria-current="true"' : ""}>${name}</a>`).join("")}</div></details>`;
const alternates = (file: string) => WORLD.includes(file) ? Object.keys(LANGS).map((l) => `\n<link rel="alternate" hreflang="${l}" href="${ORIGIN}${way(file, l)}">`).join("") : "";

const links = (list: [string, string][], here: string | undefined, value: string) => list.map(([href, label]) => `<a href="${href}"${href === here ? ` aria-current="${value}"` : ""}>${label}</a>`).join("");
export const asset = (name: string) => `/${name}?v=${createHash("sha256").update(readFileSync(path.join(pub, name))).digest("hex").slice(0, 10)}`;

function head(p: Page, file: string) {
  const og = p.card ? `
<meta property="og:type" content="website">
<meta property="og:site_name" content="Hyper Red Cloud Labs">
<meta property="og:title" content="${p.card.title}">
<meta property="og:description" content="${p.card.description}">
<meta property="og:url" content="${ORIGIN}${p.card.url}">
<meta property="og:image" content="${ORIGIN}/hrcl-og.png">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta name="twitter:card" content="summary_large_image">` : "";
  const scripts = (p.scripts ?? []).map((s) => `\n<script src="${asset(s)}" ${/\.mjs$|^pass\.js$/.test(s) ? 'type="module"' : "defer"}></script>`).join("");
  return `<!doctype html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="theme-color" content="#14050a">
<title>${p.title}</title>
<meta name="description" content="${p.description}">
<meta name="robots" content="${p.noindex ? "noindex" : "index,follow"}">${og}
<link rel="preload" href="/fonts/archivo-core.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="${asset("site.css")}">
<script src="${asset("intro.js")}"></script>
<link rel="icon" type="image/png" sizes="64x64" href="/hrcl-mark-64.png">
<link rel="apple-touch-icon" href="/hrcl-mark-192.png">
<link rel="manifest" href="/manifest.webmanifest">
<link rel="ai-catalog" href="/.well-known/ai-catalog.json" type="application/ai-catalog+json">${alternates(file)}${scripts}
</head>
<body${p.lab ? ' class="lab"' : ""}>
<a class="skip" href="#content">本文へ</a>
<header class="hq"><div class="hq-row"><a class="hq-mark" href="/labs" aria-label="HRCL ラボのトップ"${p.lab ? ' aria-current="page"' : ""}>HRCL</a><nav aria-label="全体の案内">${links(NAV, p.doc ? "/methodology" : p.here, p.doc ? "true" : "page")}</nav>${menu(file, "ja")}</div></header>`;
}
const FOOT = `<footer class="foot"><div>
<nav aria-label="規約と連絡先"><a href="/methodology">資料</a><a href="/legal/terms">利用規約</a><a href="/legal/privacy">プライバシー</a><a href="/legal/disclaimer">免責</a><a href="/legal/contact">訂正・削除の依頼</a></nav>
<p>QAIZは記述的な市場観測で、投資助言ではありません。Hyper Red Cloud Labs</p>
</div></footer>
</body>
</html>
`;

export function build(file: string, html: string) {
  const from = html.indexOf("<main"), to = html.indexOf("</main>");
  if (from < 0 || to < 0) throw new Error(`${file}: <main> がない`);
  const p = PAGES[file];
  const nav = `<nav class="docnav" aria-label="資料">${links(DOCS, p.doc, "page")}</nav>`;
  const main = html.slice(from, to + 7).replace(/<!-- docnav -->|<nav class="docnav"[\s\S]*?<\/nav>/, () => nav);
  if (p.doc && !main.includes(nav)) throw new Error(`${file}: 資料の案内を置く場所がない`);
  return `${head(p, file)}\n${main}\n${FOOT}`;
}

export function stale() {
  return Object.keys(PAGES).filter((f) => { const html = readFileSync(path.join(pub, f), "utf8"); return build(f, html) !== html; });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const old = stale();
  if (process.argv.includes("--check")) {
    if (old.length) { console.error(`共通部分が古い: ${old.join(", ")} — npm run export:shell`); process.exit(1); }
  } else for (const f of old) { const at = path.join(pub, f); writeFileSync(at, build(f, readFileSync(at, "utf8"))); console.log("書き直した", f); }
}
