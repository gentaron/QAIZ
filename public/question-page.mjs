import { between, starPath, starShape } from "./star.mjs";
import { makeQuestion, QUESTIONS } from "./question.mjs";

const $ = (id) => document.getElementById(id), SVG = "http://www.w3.org/2000/svg", still = matchMedia("(prefers-reduced-motion:reduce)").matches;
const ja = document.documentElement.lang, L = globalThis.QAIZ, locale = L.locale, t = L.t;
const digits = (v, d) => v.toLocaleString(locale, { minimumFractionDigits: d, maximumFractionDigits: d });
const words = {
  text: (i) => t(QUESTIONS[i]), company: L.company, country: L.country, money: L.money,
  pct: (v, d = 1) => digits(v, d) + "%", signed: (v) => (v > 0 ? "+" : "") + digits(v, 1) + "%", yen: (v) => (ja === "ja" ? digits(v, 1) + "円" : "¥" + digits(v, 1)),
};
const KEY = "qaiz-stars", read = () => { try { const v = JSON.parse(localStorage.getItem(KEY) ?? "[]"); return Array.isArray(v) ? v.filter(Number.isInteger).slice(-60) : []; } catch { return []; } };
let kept = read(), data = {}, now = null, shape = starShape(20270101), turning = 0;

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
function show(seed) {
  now = makeQuestion(seed, data, words);
  morph(starShape(seed));
  $("q-text").textContent = now.text; $("q-text").classList.remove("in"); void $("q-text").offsetWidth; $("q-text").classList.add("in");
  $("q-facts").replaceChildren(...now.facts.flatMap((f) => { const a = document.createElement("a"); a.href = f.url; a.rel = "noopener noreferrer"; a.target = "_blank"; a.textContent = f.source; return [f.text + " ", a]; }));
  $("q-keep").disabled = kept.includes(seed); $("q-status").textContent = "";
  history.replaceState(null, "", "#" + seed);
}
const next = () => show(crypto.getRandomValues(new Uint32Array(1))[0] % 1_000_000);
function sky() {
  $("q-sky").replaceChildren(...kept.map((seed) => {
    const b = document.createElement("button"), s = document.createElementNS(SVG, "svg"), p = document.createElementNS(SVG, "path");
    s.setAttribute("viewBox", "0 0 100 100"); s.setAttribute("aria-hidden", "true"); p.setAttribute("fill-rule", "evenodd"); p.setAttribute("d", starPath(starShape(seed))); s.append(p);
    b.type = "button"; b.setAttribute("aria-label", makeQuestion(seed, data, words).text); b.append(s);
    b.addEventListener("click", () => { show(seed); $("q-heading").scrollIntoView({ behavior: still ? "auto" : "smooth" }); });
    return b;
  }));
}
$("q-path").setAttribute("d", starPath(shape));
$("q-star").addEventListener("click", next); $("q-next").addEventListener("click", next);
$("q-keep").addEventListener("click", () => {
  if (!now || kept.includes(now.seed)) return;
  kept = [...kept, now.seed].slice(-60); try { localStorage.setItem(KEY, JSON.stringify(kept)); } catch { /* 覚えられない環境では、開いている間だけ並ぶ */ }
  $("q-keep").disabled = true; $("q-status").textContent = t("星座に加えました。"); sky();
});
$("q-copy").addEventListener("click", async () => {
  if (!now) next();
  const text = `${now.text}\n\n${t("この問いを、賛成と反対の両方から考えて。最後に、確かめられる事実と、確かめられないことを分けて。")}`;
  try { await navigator.clipboard.writeText(text); $("q-status").textContent = t("コピーしました。"); } catch { $("q-status").textContent = t("コピーできませんでした。"); }
});
const part = (p) => fetch(p).then((r) => (r.ok ? r.json() : null)).then((v) => v?.data).catch(() => undefined);
const [companies, world, rates, euro] = await Promise.all([part("/api/economy/companies"), part("/api/economy/world"), part("/api/economy/us-rates"), part("/api/economy/euro")]);
data = { companies, world, rates, euro };
const asked = /^#(\d{1,6})$/.exec(location.hash);
if (asked) show(Number(asked[1])); else next();
sky();
