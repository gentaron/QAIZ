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
test("About page is reachable from both public dashboards and links back",()=>{
 for(const p of ["index.html","worldfield.html"]) assert.ok(read(p).includes('href="/about.html"'));
 const about=read("about.html");
 assert.ok(about.includes('href="/"'));assert.ok(about.includes('href="/worldfield.html"'));
 assert.ok(about.includes("創作と現実の境界"));
 for(const img of ["MinaEurekaErnst","LaylaVirelNova","KatePatton","LillieArdent","NinnyOffenbach"]) assert.ok(about.includes("/"+img+".png"));
});
test("Theme uses six digit chart colors for both schemes",()=>{
 const css=read("eureka-theme.css");
 for(const key of ["bg","panel","panel2","panel3","line","line2","grid","text","muted","dim","accent","accent2","pos","neg","warn"]) assert.equal([...css.matchAll(new RegExp("--"+key+":#[0-9a-f]{6}(?=[;\\s])","gi"))].length,2,key);
});
