import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const read=(name:string)=>readFileSync(`${import.meta.dirname}/../public/${name}`, "utf8");
test("Eureka pages preserve observation element contract",()=>{
 const world=read("worldfield.html");
 for(const id of ["refresh","status","cards","sources","distance","prediction","coverage","history"]) assert.equal(world.split('id="'+id+'"').length,2,id);
 assert.ok(world.includes('src="/worldfield.js"'));
 assert.ok(world.includes('/api/worldfield/history?days=30'));
});
test("all four pages share the wordmark, theme controls, and navigation with the correct active route", () => {
 const pages = [
  ["index.html", "/"], ["worldfield.html", "/worldfield.html"], ["fx.html", "/fx.html"], ["about.html", "/about.html"],
 ];
 const links = [["/", "市場分析 Market Field"], ["/worldfield.html", "世界観測"], ["/fx.html", "FX分析"], ["/about.html", "Vault Range"]];
 const headers = pages.map(([file, route]) => {
  const html = read(file);
  const header = html.match(/<header class="qaiz-header">[\s\S]*?<\/header>/)?.[0];
  assert.ok(header, file);
  assert.match(html, /href="\/qaiz-shell\.css"/);
  assert.match(html, /src="\/qaiz-theme\.js"/);
  assert.match(header, /QAIZ <span class="qaiz-brand-suffix">WF<\/span>/);
  const nav = header.match(/<nav[^>]*>[\s\S]*?<\/nav>/)?.[0] ?? "";
  assert.deepEqual([...nav.matchAll(/<a href="([^"]+)"([^>]*)>([\s\S]*?)<\/a>/g)].map(([, url, attrs, title]) =>
   [url, title.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim(), attrs.includes('aria-current="page"')]),
   links.map(([url, title]) => [url, title, url === route]), file);
  return header.replace(' aria-current="page"', "");
 });
 assert.equal(new Set(headers).size, 1);
});
test("Market Field leaves the Japanese section name above the identity mark", () => {
 const market = read("index.html");
 assert.match(market, /<h1>市場分析<\/h1>\s*<p class="market-field-wordmark">Market Field<\/p>/);
 assert.match(market, /\$\{panelMarketResearch\(\)\}\s*\$\{panelSummary\(d\)\}/);
});
test("About page is reachable from both public dashboards and links back",()=>{
 for(const p of ["index.html","worldfield.html"]) assert.ok(read(p).includes('href="/about.html"'));
 const about=read("about.html");
 assert.ok(about.includes('href="/"'));assert.ok(about.includes('href="/worldfield.html"'));
 assert.ok(about.includes("創作と現実の境界"));
});
test("About page uses same-origin portraits and the public publication links",()=>{
 const about=read("about.html");
 const portraits=[...about.matchAll(/<img[^>]* src="([^"]+)"/g)].map(([,src])=>src);
 for(const src of portraits) assert.ok(src.startsWith("/portraits/"),src);
 assert.deepEqual(portraits.map(src=>src.slice("/portraits/".length)),[
  "MinaEurekaErnst.png","LaylaVirelNova.png","KatePatton.png","LillieArdent.png","NinnyOffenbach.png",
 ]);
 const note="https://note.com/gensnotes";
 const facebook="https://www.facebook.com/share/1Kkeo4WoPd/";
 const externalLinks=[...about.matchAll(/href="((?:[a-z]+:)?\/\/[^"]+)"/gi)].map(([,href])=>href);
 assert.deepEqual([...new Set(externalLinks)].sort(),[note,facebook].sort());
 const orbitalCard=about.match(/<h3>Orbital Eternity<\/h3>[\s\S]*?<\/article>/)?.[0];
 assert.ok(orbitalCard?.includes(`href="${facebook}"`));
 assert.doesNotMatch(about,/worldedu\.txt|character-names_JP\.txt|image リポジトリ/);
});
test("Theme uses six digit chart colors for both schemes",()=>{
 const css=read("eureka-theme.css");
 for(const key of ["bg","panel","panel2","panel3","line","line2","grid","text","muted","dim","accent","accent2","pos","neg","warn"]) assert.equal([...css.matchAll(new RegExp("--"+key+":#[0-9a-f]{6}(?=[;\\s])","gi"))].length,2,key);
});
