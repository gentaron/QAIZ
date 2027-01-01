import { between, freshStar, look, starPath, starShape } from "./star.mjs";
import { cleanTheme, express, GENE_IDS, GENES, kinship, TAGS } from "./question.mjs";

const $ = (id) => document.getElementById(id), SVG = "http://www.w3.org/2000/svg", still = matchMedia("(prefers-reduced-motion:reduce)").matches;
const { t } = globalThis.QAIZ, text = (s) => t(s), one = (xs) => xs[Math.floor(Math.random() * xs.length)];
const KEY = "qaiz-net", MAX = 1000, SHOWN = 90;
/** とっておいた問い。文ではなく、型と言葉と星の番号だけを覚える。言葉を切り替えても読める */
const valid = (x) => x && Array.isArray(x.g) && x.g.length > 0 && x.g.length < 3 && x.g.every((g) => GENES[g]) && Number.isInteger(x.s);
const load = () => { try { const v = JSON.parse(localStorage.getItem(KEY) ?? "[]"); return Array.isArray(v) ? v.filter(valid).slice(0, MAX).map((x) => ({ g: x.g, t: cleanTheme(x.t), s: x.s >>> 0 })) : []; } catch { return []; } };
const tie = (x, y) => kinship({ genes: x.g, theme: x.t }, { genes: y.g, theme: y.t });
const ask = (x) => express(x.g, x.t, text), same = (x, y) => x.g.join() === y.g.join() && x.t === y.t;
let kept = load(), now = null, shape = starShape(20270101), turning = 0, chosen = null, theme = "";
const store = () => { try { localStorage.setItem(KEY, JSON.stringify(kept)); return true; } catch { return false; } };

function morph(to) {
  const from = shape, id = ++turning, began = performance.now();
  if (still) { shape = to; $("q-path").setAttribute("d", starPath(shape)); return; }
  const step = (at) => {
    if (id !== turning) return;
    const p = Math.min(1, (at - began) / 900), e = 1 - Math.pow(1 - p, 4);
    shape = between(from, to, e); $("q-path").setAttribute("d", starPath(shape));
    if (p < 1) requestAnimationFrame(step); else shape = to;
  };
  requestAnimationFrame(step);
}
const looks = () => kept.map((x) => look(starShape(x.s)));
function show(x) {
  const q = ask(x), old = kept.find((k) => same(k, x));
  // 手元のどの星とも違う形を、とっておく前に決めておく
  now = { ...x, s: old ? old.s : freshStar(Math.floor(Math.random() * 4294967296), looks()) };
  morph(starShape(now.s));
  for (const [id, v] of [["q-fact", q.fact], ["q-text", q.text]]) { const e = $(id); e.textContent = v; e.classList.remove("in"); void e.offsetWidth; e.classList.add("in"); }
  $("q-src").textContent = q.src; $("q-counter").textContent = q.counter;
  $("q-keep").disabled = !!old; $("q-status").textContent = "";
  history.replaceState(null, "", "#" + x.g.join("+"));
}
let bag = [];
/** 全部の型をひと回りするまで、同じ話は出さない */
const next = () => { if (!bag.length) bag = GENE_IDS.filter((g) => g !== now?.g[0]); const g = bag.splice(Math.floor(Math.random() * bag.length), 1)[0]; show({ g: [g], t: theme }); };
const copy = async (v) => { try { await navigator.clipboard.writeText(v); return t("コピーしました。"); } catch { return t("コピーできませんでした。"); } };
/** かけ合わせる相手。もうある組は選ばない */
const mates = (x) => kept.filter((k) => k.g[0] !== x.g[0] && !kept.some((o) => o.g.length === 2 && o.g.includes(k.g[0]) && o.g.includes(x.g[0])));
const star = (x, size) => { const s = document.createElementNS(SVG, "svg"), p = document.createElementNS(SVG, "path"); s.setAttribute("viewBox", "0 0 100 100"); s.setAttribute("aria-hidden", "true"); if (size) s.setAttribute("width", size); p.setAttribute("fill-rule", "evenodd"); p.setAttribute("d", starPath(starShape(x.s))); s.append(p); return s; };
const tone = (x) => "tone-" + GENES[x.g.at(-1)].tag;
const why = (k) => (k.why === "parent" ? t("親子: {0}", text(GENES[k.gene].noun)) : k.why === "gene" ? t("同じ話: {0}", text(GENES[k.gene].noun)) : k.why === "theme" ? t("同じ言葉") : t("同じ仲間: {0}", text(TAGS[k.tag])));

/** つながりの強いものほど近くに寄せ、全体は真ん中へ引く。並び順から始めるので、同じ網はいつも同じ形になる */
function place(list, links) {
  const n = list.length, at = list.map((x, i) => { const a = i * 2.39996, d = 0.1 + 0.4 * Math.sqrt((i + 0.5) / n); return { x: 0.5 + Math.cos(a) * d, y: 0.5 + Math.sin(a) * d }; }), gap = 0.8 / Math.sqrt(n);
  for (let step = 0; step < 220; step++) {
    const cool = 0.05 * (1 - step / 220), push = at.map((p) => ({ x: (0.5 - p.x) * 2.6, y: (0.5 - p.y) * 2.6 }));
    for (let i = 0; i < n; i++) for (let j = 0; j < i; j++) { const dx = at[i].x - at[j].x || 1e-4, dy = at[i].y - at[j].y || 1e-4, d = Math.hypot(dx, dy), f = ((gap * gap) / (d * d)) * (d < gap * 0.8 ? 3 : 1); push[i].x += dx * f; push[i].y += dy * f; push[j].x -= dx * f; push[j].y -= dy * f; }
    for (const { i, j, k } of links) { const dx = at[i].x - at[j].x, dy = at[i].y - at[j].y, f = (Math.hypot(dx, dy) / gap) * 0.22 * k.weight; push[i].x -= dx * f; push[i].y -= dy * f; push[j].x += dx * f; push[j].y += dy * f; }
    at.forEach((p, i) => { const d = Math.hypot(push[i].x, push[i].y) || 1, m = Math.min(d, cool) / d; p.x += push[i].x * m; p.y += push[i].y * m; });
  }
  const xs = at.map((p) => p.x), ys = at.map((p) => p.y), lo = [Math.min(...xs), Math.min(...ys)], wide = [Math.max(...xs) - lo[0] || 1, Math.max(...ys) - lo[1] || 1];
  return at.map((p) => (n === 1 ? { x: 50, y: 50 } : { x: 10 + ((p.x - lo[0]) / wide[0]) * 80, y: 10 + ((p.y - lo[1]) / wide[1]) * 80 }));
}
function pickOne(x) {
  chosen = x; $("net-card").hidden = !x;
  for (const g of $("net").querySelectorAll(".node")) g.classList.toggle("on", g.dataset.s === String(x?.s));
  for (const l of $("net").querySelectorAll("line")) l.classList.toggle("on", x ? l.dataset.a === String(x.s) || l.dataset.b === String(x.s) : false);
  if (!x) return;
  const q = ask(x), ties = kept.filter((k) => k !== x).map((k) => tie(x, k)).filter((k) => k.weight), count = new Map();
  for (const k of ties) count.set(why(k), (count.get(why(k)) ?? 0) + 1);
  $("net-fact").textContent = q.fact; $("net-text").textContent = q.text;
  $("net-why").textContent = count.size ? [...count].map(([w, c]) => `${w} (${c})`).join(" / ") : t("まだ、つながる問いがありません。");
  $("net-child").disabled = !mates(x).length;
}
function net() {
  const shown = kept.slice(-SHOWN), links = [];
  $("net-count").textContent = kept.length ? t("{0}個の問いがあります。{1}個まで、この端末に残ります。星は、手元のどの星とも違う形になります。", kept.length, MAX) : t("まだ空です。「とっておく」を押すと、問いが星になって、つながりのある問いと線で結ばれます。1000個まで、ぜんぶ違う形の星になります。");
  for (const id of ["net", "net-copy", "net-more"]) $(id).hidden = !kept.length;
  if (!kept.length) { pickOne(null); return; }
  for (let i = 0; i < shown.length; i++) for (let j = 0; j < i; j++) { const k = tie(shown[i], shown[j]); if (k.weight) links.push({ i, j, k }); }
  // 線が多すぎると読めない。問いごとに、強いほうから 3 本まで
  const used = shown.map(() => 0), drawn = links.sort((a, b) => b.k.weight - a.k.weight).filter(({ i, j }) => (used[i] < 3 && used[j] < 3 ? (used[i]++, used[j]++, true) : false));
  const at = place(shown, drawn), size = Math.max(8, Math.min(22, 64 / Math.sqrt(shown.length))), s = document.createElementNS(SVG, "svg");
  s.setAttribute("viewBox", "0 0 100 100"); s.setAttribute("role", "group"); s.setAttribute("aria-label", t("わたしの問いの網"));
  for (const { i, j, k } of drawn) { const l = document.createElementNS(SVG, "line"); l.setAttribute("x1", at[i].x); l.setAttribute("y1", at[i].y); l.setAttribute("x2", at[j].x); l.setAttribute("y2", at[j].y); l.setAttribute("class", "tie-" + k.weight); l.dataset.a = shown[i].s; l.dataset.b = shown[j].s; s.append(l); }
  shown.forEach((x, i) => {
    const g = document.createElementNS(SVG, "g"), c = document.createElementNS(SVG, "circle"), p = document.createElementNS(SVG, "path");
    g.setAttribute("class", "node " + tone(x)); g.setAttribute("transform", `translate(${(at[i].x - size / 2).toFixed(2)} ${(at[i].y - size / 2).toFixed(2)}) scale(${(size / 100).toFixed(4)})`);
    g.setAttribute("tabindex", "0"); g.setAttribute("role", "button"); g.setAttribute("aria-label", ask(x).text); g.dataset.s = x.s;
    c.setAttribute("cx", 50); c.setAttribute("cy", 50); c.setAttribute("r", 56); p.setAttribute("fill-rule", "evenodd"); p.setAttribute("d", starPath(starShape(x.s))); g.append(c, p);
    g.addEventListener("click", () => pickOne(x)); g.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); pickOne(x); } }); s.append(g);
  });
  $("net").replaceChildren(s); if (kept.length > SHOWN) $("net-count").textContent += " " + t("網に出ているのは、新しい{0}個です。", SHOWN); pickOne(kept.includes(chosen) ? chosen : kept.at(-1)); if ($("net-more").open) list();
}
const list = () => $("net-list").replaceChildren(...[...kept].reverse().map((x) => { const li = document.createElement("li"), b = document.createElement("button"), s = document.createElement("span"); b.type = "button"; b.className = tone(x); s.textContent = ask(x).text; b.append(star(x, 34), s); b.addEventListener("click", () => { if (!kept.slice(-SHOWN).includes(x)) { show(x); $("q-heading").scrollIntoView({ behavior: still ? "auto" : "smooth" }); } else { pickOne(x); $("net-heading").scrollIntoView({ behavior: still ? "auto" : "smooth" }); } }); li.append(b); return li; }));
const up = () => $("q-heading").scrollIntoView({ behavior: still ? "auto" : "smooth", block: "start" });

$("q-path").setAttribute("d", starPath(shape));
$("q-star").addEventListener("click", next); $("q-next").addEventListener("click", next);
$("q-keep").addEventListener("click", () => {
  if (!now || kept.some((k) => same(k, now))) return;
  if (kept.length >= MAX) { $("q-status").textContent = t("いっぱいです。網から1つ外すと、また入ります。"); return; }
  const x = { g: now.g, t: now.t, s: now.s }; kept.push(x); chosen = x;
  $("q-keep").disabled = true; $("q-status").textContent = store() ? t("網に加えました。いま{0}個です。", kept.length) : t("この端末には残せません。ページを閉じると消えます。"); net();
});
$("q-copy").addEventListener("click", async () => { if (!now) next(); const q = ask(now); $("q-status").textContent = await copy(`${q.fact} (${q.src})\n${q.text}\n\n${t("この問いを、自分の仕事や生活の具体的な場面に置きかえて、もっと鋭い問いを3つ作って。どの話題にも使える言い方は捨てて。それぞれに、いちばん強い反論、問いが崩れるとき、次に確かめることを1行ずつ付けて。")}`); });
$("q-form").addEventListener("submit", (e) => { e.preventDefault(); theme = cleanTheme($("q-theme").value); $("q-theme").blur(); bag = []; next(); up(); });
$("net-child").addEventListener("click", () => { const other = one(mates(chosen)); if (!other) return; show({ g: [chosen.g[0], other.g[0]], t: "" }); $("q-status").textContent = t("親: {0} × {1}", text(GENES[chosen.g[0]].noun), text(GENES[other.g[0]].noun)); up(); });
$("net-open").addEventListener("click", () => { show(chosen); up(); });
$("net-drop").addEventListener("click", () => { kept = kept.filter((k) => k !== chosen); chosen = null; store(); net(); if (now) $("q-keep").disabled = kept.some((k) => same(k, now)); });
$("net-copy").addEventListener("click", async () => { $("net-copy").textContent = await copy(`${t("これは、わたしがとっておいた問いです。つながりを読んで、まだ問われていない問いを3つ育てて。")}\n\n${kept.slice(-60).map((x) => "- " + ask(x).text).join("\n")}`); setTimeout(() => { $("net-copy").textContent = t("網をAIに渡す"); }, 2500); });
$("net-more").addEventListener("toggle", () => { if ($("net-more").open) list(); });
const asked = decodeURIComponent(location.hash.slice(1)).split("+").filter((g) => GENES[g]).slice(0, 2);
if (asked.length) show({ g: asked, t: "" }); else next();
net();
