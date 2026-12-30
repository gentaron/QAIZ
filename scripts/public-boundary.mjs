import { readdirSync, lstatSync } from "node:fs";
import { join } from "node:path";
const allowed = new Set([
  "_headers",
  "almanac.html",
  "fonts/archivo-OFL.txt",
  "fonts/archivo-latin.woff2",
  "fonts/orbitron-OFL.txt",
  "fonts/orbitron-latin.woff2",
  "index.html",
  "inflation-import.mjs",
  "inflation-model.mjs",
  "inflation-panel.mjs",
  "eureka-maintenance.webp",
  "labs.css",
  "labs.html",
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
  "philosophy.html",
  "favicon.ico",
  "hq.css",
  "hrcl-mark-192.png",
  "hrcl-mark-512.png",
  "hrcl-mark-64.png",
  "hrcl-og.png",
  "rights.html",
  "site.css",
  "site.js"
]);
export function checkPublicBoundary(root) {
  const walk = (relative = "") => {
    const dir = join(root, "public", relative);
    if (lstatSync(dir).isSymbolicLink()) throw new Error("Public boundary: symbolic link " + relative);
    for (const name of readdirSync(dir)) {
      const rel = relative ? relative + "/" + name : name;
      const stat = lstatSync(join(root, "public", rel));
      if (stat.isSymbolicLink()) throw new Error("Public boundary: symbolic link " + rel);
      if (stat.isDirectory()) { walk(rel); continue; }
      if (!stat.isFile() || !allowed.has(rel)) throw new Error("Public boundary: unreviewed asset " + rel);
    }
  };
  walk();
}
