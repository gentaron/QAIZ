import { readdirSync, lstatSync } from "node:fs";
import { join } from "node:path";
const allowed = new Set([
  "_headers",
  "almanac.html",
  "fonts/archivo-OFL.txt",
  "index.html",
  "inflation-import.mjs",
  "inflation-model.mjs",
  "inflation-panel.mjs",
  "eureka-maintenance.webp",
  "fonts/archivo-core.woff2",
  "labs.html",
  "speculation.json",
  "labs.js",
  "legal/contact.html",
  "legal/disclaimer.html",
  "legal/index.html",
  "legal/privacy.html",
  "legal/terms.html",
  "manifest.webmanifest",
  "methodology.html",
  "pass.html",
  "pass.js",
  "question-page.mjs", "question-home.mjs",
  "question.html",
  "question.mjs",
  "star.mjs",
  "philosophy.html",
  "favicon.ico",
  "hrcl-mark-192.png",
  "hrcl-mark-512.png",
  "hrcl-mark-64.png",
  "hrcl-og.png",
  "hrcl-app-512.png",
  "rights.html",
  "site.css",
  "intro.js", "site.js"
]);
// ほかの言葉のページ。scripts/i18n.ts が日本語のページから書き出す (test/i18n.test.ts が中身を確かめる)
const WORLD = /^(?:(?:en|zh|hi|es|ar|fr|bn|pt|ru|id)\/(?:index|question|pass|labs)\.html|i18n\/(?:en|zh|hi|es|ar|fr|bn|pt|ru|id)\.js)$/;
// 封印ページ (src/sealed.ts)。暗号化した中身だけを置く
const SEALED = /^sealed\/[0-9a-f]{32}\.bin$/;
export function checkPublicBoundary(root) {
  const walk = (relative = "") => {
    const dir = join(root, "public", relative);
    if (lstatSync(dir).isSymbolicLink()) throw new Error("Public boundary: symbolic link " + relative);
    for (const name of readdirSync(dir)) {
      const rel = relative ? relative + "/" + name : name;
      const stat = lstatSync(join(root, "public", rel));
      if (stat.isSymbolicLink()) throw new Error("Public boundary: symbolic link " + rel);
      if (stat.isDirectory()) { walk(rel); continue; }
      if (!stat.isFile() || !(allowed.has(rel) || WORLD.test(rel) || SEALED.test(rel))) throw new Error("Public boundary: unreviewed asset " + rel);
    }
  };
  walk();
}
