/** 市場ページの問い。画面に出ている会社の決算だけから作る */
import { numberQuestion } from "./question.mjs";

const $ = (id) => document.getElementById(id), L = globalThis.QAIZ, t = L.t, digits = (v, d) => v.toLocaleString(L.locale, { minimumFractionDigits: d, maximumFractionDigits: d });
const words = { text: (s) => t(s), company: L.company, money: L.money, num: digits, signed: L.signed };
const data = { companies: await fetch("/api/economy/companies").then((r) => (r.ok ? r.json() : null)).then((v) => v?.data).catch(() => undefined) };
let last = "";
function draw() {
  let q = null; for (let i = 0; i < 12 && (!q || q.text === last); i++) q = numberQuestion(Math.floor(Math.random() * 1_000_000), data, words);
  if (!q) { $("number-question").hidden = true; return; }
  last = q.text; $("nq-text").textContent = q.text; $("nq-counter").textContent = q.counter;
  $("nq-facts").replaceChildren(t("決算の組み合わせを{0}通り比べて見つけました。", digits(q.looked, 0)), " ", ...q.facts.flatMap((f) => { const a = document.createElement("a"); a.href = f.url; a.rel = "noopener noreferrer"; a.target = "_blank"; a.textContent = f.source; return [f.text + " ", a, " "]; }));
}
$("nq-next").addEventListener("click", draw); draw();
