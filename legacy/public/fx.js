"use strict";
const $ = id => document.getElementById(id);
const form = $("fx-filters");
const baseSelect = $("fx-base");
const quoteSelect = $("fx-quote");
const dateInput = $("fx-date");
const horizonSelect = $("fx-horizon");
const canvas = $("fx-chart");
const results = $("fx-results");
const status = $("fx-status");
const today = new Date().toISOString().slice(0, 10);
let desk;
let pending;

const format = (x, places, signDisplay = "auto") => Number.isFinite(x)
  ? new Intl.NumberFormat("ja", { maximumFractionDigits: places, signDisplay }).format(x) : "—";
const pct = x => Number.isFinite(x) ? format(x, 2, "exceptZero") + "%" : "—";
const time = x => x ? x.replace("T", " ").slice(0, 16) + " UTC" : "—";
const color = x => x > 0 ? "fx-up" : x < 0 ? "fx-down" : "";
const el = (tag, value, className) => {
  const node = document.createElement(tag);
  if (value !== undefined && value !== null) node.textContent = value;
  if (className) node.className = className;
  return node;
};
const fill = (id, nodes) => $(id).replaceChildren(...nodes);
const value = (id, content) => { $(id).textContent = content; };

function setStatus(state, text) {
  status.dataset.state = state;
  status.textContent = text;
}

function metric(label, text, cls) {
  const node = el("div", null, "fx-metric");
  node.append(el("small", label), el("strong", text, cls));
  return node;
}
function selectOptions(select, data, code) {
  select.options.length = 0;
  data.forEach(row => select.add(new Option(row.code + " · " + row.country, row.code)));
  select.value = code;
}

function ranking(data) {
  const { base, quote, horizon } = data.legs;
  const point = row => row.legs.find(leg => leg.sessions === horizon);
  const sorted = data.ranking.slice().sort((a, b) => (point(b).returnPct ?? -Infinity) - (point(a).returnPct ?? -Infinity));
  fill("fx-strength", sorted.map((row, index) => {
    const tr = el("tr");
    if (row.code === base || row.code === quote) tr.className = "fx-selected";
    const selected = point(row);
    const code = el("button", row.code, "fx-currency");
    code.type = "button";
    code.title = row.country;
    code.setAttribute("aria-label", row.country + " " + row.code + " を基軸通貨にする");
    code.onclick = () => {
      if (row.code === quoteSelect.value) quoteSelect.value = baseSelect.value;
      baseSelect.value = row.code;
      form.requestSubmit();
    };
    const label = el("td");
    label.append(el("small", selected.returnPct === null ? "— " : String(index + 1) + " "), code);
    tr.append(label, ...row.legs.map(leg => el("td", pct(leg.returnPct), color(leg.returnPct))),
      el("td", selected.up === null ? "—" : selected.up + "/" + selected.peers));
    return tr;
  }));
}

function drivers(model) {
  const factors = $("fx-factors"), diagnostics = $("fx-diagnostics");
  factors.replaceChildren();
  diagnostics.replaceChildren();
  if (model.status !== "estimated") {
    value("fx-fit-status", "要因分解に必要な観測が不足しています。比較期間の共通データ " + model.covered + "/" + model.requested + " 日。");
    return;
  }
  const row = (name, move, contribution) => {
    const tr = el("tr");
    tr.append(el("td", name), el("td", move), el("td", format(contribution, 3, "exceptZero"), color(contribution)));
    return tr;
  };
  const moderate = model.oosR2VsZero !== null && model.oosR2VsZero > 0;
  const lead = model.terms.slice().sort((a, b) => Math.abs(b.effect) - Math.abs(a.effect))[0];
  value("fx-fit-status", moderate
    ? "推定寄与の絶対値が最大の要因は " + lead.name + " です。"
    : "検証期間にゼロ変化の基準を上回る証拠が得られませんでした。寄与は参考値です。");
  factors.append(...model.terms.map(term => row(term.name, format(term.move, 2, "exceptZero") + " " + term.unit, term.effect)),
    row("基礎項", "—", model.drift), row("説明残差", "—", model.residual));
  if (model.covered !== model.requested) factors.append(row("要因欠測区間", "—", model.uncovered));
  factors.append(row("実測（合計）", "—", model.observed));
  for (const [name, result] of [
    ["検証期間 R²（ゼロ変化比）", format(model.oosR2VsZero, 3)],
    ["検証 RMSE / 基準 RMSE", format(model.oosRmse, 3) + " / " + format(model.baselineRmse, 3)],
    ["学習 / 検証", model.training + " / " + model.holdout + " 日"],
    ["要因データが揃う日", model.covered + "/" + model.requested + " 日"],
    ["要因データ期間", model.driverFrom + " ～ " + model.driverTo],
  ]) {
    const box = el("div");
    box.append(el("dt", name), el("dd", result));
    diagnostics.append(box);
  }
}

function pipelineNews(data) {
  const news = data.news;
  const input = news.inputs;
  value("fx-news-status", !news.snapshots ? "この期間の観測記録はありません。ニュース履歴は定期収集の開始後に蓄積されます。"
    : "最近の収集 " + time(news.latestAt) + " ／ " + news.snapshots + " 回。UNDERCURRENT " + input.world +
      " ／ 中銀RSS " + input.officialOk + "/" + input.officialTotal + "。関連見出しを掲載しています。");
  const names = Object.fromEntries(data.ranking.map(row => [row.code, row.country]));
  fill("fx-news", [
    [names[data.legs.base] + " · " + data.legs.base, news.base],
    [names[data.legs.quote] + " · " + data.legs.quote, news.quote],
    ["複数地域・地域未分類", news.global],
  ].map(([heading, list]) => {
    const area = el("div");
    area.append(el("h3", heading));
    if (!list.length) { area.append(el("p", "該当する観測済みの見出しはありません。", "fx-muted")); return area; }
    const ol = el("ol");
    for (const item of list) {
      const li = el("li"), link = el("a", item.title);
      const url = new URL(item.url);
      if (url.protocol !== "https:" || url.username || url.password) continue;
      link.href = url.href;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      const labels = { official: "中銀公式", rss: "配信元見出し", world: "未検証の観測" };
      li.append(link, el("small", item.source + " · " + labels[item.origin] + " · " + item.topics.join(" / ")),
        el("small", "公表 " + time(item.publishedAt) + " · QAIZ観測 " + time(item.observedAt)));
      if (item.reaction) li.append(el("small", data.legs.base + "/" + data.legs.quote + " 周辺の騰落 " +
        pct(item.reaction.returnPct) + " · " + item.reaction.from + " → " + item.reaction.to));
      ol.append(li);
    }
    area.append(ol);
    return area;
  }));
}

function draw() {
  if (!desk) return;
  const all = desk.history.slice(-Number($("fx-range").value));
  const points = all.filter(row => Number.isFinite(row.rate));
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const { width: w, height: h } = canvas.getBoundingClientRect();
  const scale = window.devicePixelRatio || 1;
  canvas.width = Math.round(w * scale);
  canvas.height = Math.round(h * scale);
  ctx.scale(scale, scale);
  const css = getComputedStyle(canvas);
  const paint = name => css.getPropertyValue("--" + name).trim();
  ctx.fillStyle = paint("muted");
  ctx.font = "12px " + paint("qaiz-sans");
  if (points.length < 2) {
    value("fx-chart-caption", "対象期間に十分なレートがありません");
    ctx.fillText("日次観測待ち", 12, 22);
    return;
  }
  const lo = Math.min(...points.map(x => x.rate));
  const hi = Math.max(...points.map(x => x.rate));
  const pad = Math.max((hi - lo) * 0.08, Math.abs(hi) * 0.00005);
  const min = lo - pad, max = hi + pad;
  const left = Math.min(w / 4, 75), right = w - 12, top = 11, bottom = h - 28;
  const x = i => left + i / (all.length - 1) * (right - left);
  const y = price => top + (max - price) / (max - min) * (bottom - top);
  value("fx-chart-caption", all[0].date + " ～ " + all.at(-1).date + " ／ " + points.length + " 観測");
  for (let i = 0; i < 5; i++) {
    const price = min + (max - min) * i / 4;
    const level = y(price);
    ctx.strokeStyle = paint("grid");
    ctx.beginPath(); ctx.moveTo(left, level); ctx.lineTo(right, level); ctx.stroke();
    ctx.fillText(format(price, 5), 0, level + 4, left - 4);
  }
  ctx.fillText(all[0].date, left, h - 6);
  ctx.textAlign = "right";
  ctx.fillText(all.at(-1).date, right, h - 6);
  const trace = new Path2D();
  const area = new Path2D();
  let last = null;

  function closeArea() {
    if (!last) return;
    area.lineTo(last.x, bottom);
    area.closePath();
  }
  all.forEach((row, i) => {
    if (!Number.isFinite(row.rate)) {
      closeArea();
      last = null;
      return;
    }
    const point = { x: x(i), y: y(row.rate) };
    if (last) trace.lineTo(point.x, point.y);
    else {
      trace.moveTo(point.x, point.y);
      area.moveTo(point.x, bottom);
    }
    area.lineTo(point.x, point.y);
    last = point;
  });
  closeArea();
  const wash = ctx.createLinearGradient(0, top, 0, bottom);
  wash.addColorStop(0, paint("fx-chart-fill"));
  wash.addColorStop(1, "transparent");
  ctx.fillStyle = wash;
  ctx.fill(area);
  ctx.strokeStyle = paint("accent");
  ctx.lineWidth = 1.75;
  ctx.lineJoin = "round";
  ctx.shadowColor = paint("fx-glow");
  ctx.shadowBlur = 9;
  ctx.stroke(trace);
  if (last) {
    ctx.fillStyle = paint("accent");
    ctx.beginPath();
    ctx.arc(last.x, last.y, 3, 0, 2 * Math.PI);
    ctx.fill();
  }
}
function render(data, api) {
  const { pair, legs, coverage } = data;
  selectOptions(baseSelect, data.ranking, legs.base);
  selectOptions(quoteSelect, data.ranking, legs.quote);
  dateInput.value = data.requestedDate;
  dateInput.max = today;
  dateInput.min = coverage.firstDate ?? "";
  horizonSelect.value = legs.horizon;
  const degraded = !data.asOf || coverage.stale || coverage.upstream === "unavailable";
  setStatus(degraded ? "unavailable" : "ready", !data.asOf
    ? "参照レートを取得できていません。" + (coverage.error ?? " 初回収集を待っています。")
    : "参考レート " + data.asOf + " ・取得 " + time(coverage.fetchedAt) +
      (coverage.stale ? " ・鮮度警告" : "") + (coverage.upstream === "unavailable" ? " ・直近の取得エラー" : ""));
  value("pair-name", legs.base + " / " + legs.quote);
  value("pair-date", data.asOf ? data.asOf + " · ECB参考レート" : "観測日なし");
  value("pair-quote", format(pair.rate, 6) + (pair.rate === null ? "" : " " + legs.quote));
  const move = pair.moves.find(row => row.sessions === legs.horizon).returnPct;
  const baseStrength = data.ranking.find(row => row.code === legs.base).legs.find(row => row.sessions === legs.horizon).returnPct;
  const quoteStrength = data.ranking.find(row => row.code === legs.quote).legs.find(row => row.sessions === legs.horizon).returnPct;
  value("fx-pair-summary", move === null ? "選択期間の騰落率は未観測です。"
    : legs.horizon + "取引日で " + legs.base + " は " + legs.quote + " に対し " + pct(move) +
      "。バスケット比では " + legs.base + " " + pct(baseStrength) + "、" + legs.quote + " " + pct(quoteStrength) + "。");
  value("fx-regime", [legs.baseNote, legs.quoteNote].filter(Boolean).join(" "));
  fill("pair-metrics", [
    ...pair.moves.map(move => metric(move.sessions + "日騰落率", pct(move.returnPct), color(move.returnPct))),
    metric("年率変動率（60日）", Number.isFinite(pair.vol60) ? pct(pair.vol60) + " / n=" + pair.volObservations : "—"),
    metric("最大下落率（252日）", pct(pair.maxDrawdown), color(pair.maxDrawdown)),
    metric("現在値の順位（252日）", Number.isFinite(pair.percentile) ? format(pair.percentile, 1) + "％点" : "—"),
  ]);
  ranking(data);
  drivers(data.attribution);
  pipelineNews(data);
  const source = el("a", coverage.source);
  source.href = coverage.url;
  const rate = el("li");
  rate.append(source, document.createTextNode(" · 観測日の範囲 " + (coverage.firstDate ?? "—") + " ～ " + (coverage.lastDate ?? "—") + "。1 " + legs.base + " あたりの " + legs.quote + "。"));
  fill("fx-sources", [
    rate,
    ...coverage.factors.map(factor => el("li", factor.name + " · " + factor.symbol + " · " + (factor.vendor ?? "取得待ち") +
      " · 使用可能日 " + (factor.latestDate ?? "—") + " · " + factor.observations + " 件")),
    el("li", "レートと要因は取得時点で配信元から得られる履歴で再計算します。ニュースの参照は " + time(coverage.cutoff) + " までにQAIZが収集した分です。"),
  ]);
  $("fx-json").href = api;
  $("fx-csv").disabled = !data.history.length;
  results.hidden = false;
  draw();
}

async function load(params, reset = false) {
  pending?.abort();
  const controller = new AbortController();
  pending = controller;
  setStatus("loading", "観測データを取得しています");
  form.setAttribute("aria-busy", "true");
  results.setAttribute("aria-busy", "true");
  const request = "/api/fx?" + params.toString();
  try {
    const response = await fetch(request, { signal: controller.signal });
    if (response.status === 400 && reset) return load(new URLSearchParams());
    if (!response.ok) throw new Error(response.status === 400 ? "通貨ペア・日付・期間を確認してください。" : "FXデータを取得できません。");
    const data = await response.json();
    if (data.schema !== "qaiz.fx/1") throw new Error("FXデータの形式を確認できません。");
    if (controller.signal.aborted) return;
    desk = data;
    render(data, request);
    history.replaceState(null, "", params.size ? "?" + params.toString() : location.pathname);
  } catch (error) {
    if (!controller.signal.aborted) setStatus("unavailable", error.message);
  } finally {
    if (pending === controller) {
      form.removeAttribute("aria-busy");
      results.removeAttribute("aria-busy");
    }
  }
}
form.addEventListener("submit", event => {
  event.preventDefault();
  if (baseSelect.value === quoteSelect.value) {
    setStatus("unavailable", "異なる通貨を選択してください。");
    return;
  }
  load(new URLSearchParams(new FormData(form)));
});
$("fx-swap").addEventListener("click", () => {
  [baseSelect.value, quoteSelect.value] = [quoteSelect.value, baseSelect.value];
  form.requestSubmit();
});
$("fx-range").addEventListener("change", draw);
new ResizeObserver(draw).observe(canvas);
document.addEventListener("qaiz-theme-change", draw);
$("fx-csv").addEventListener("click", () => {
  const csv = ["date,base,quote,reference_rate", ...desk.history.map(row =>
    [row.date, desk.legs.base, desk.legs.quote, row.rate ?? ""].join(","))].join("\n");
  const link = el("a");
  link.href = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  link.download = "qaiz-fx-" + desk.legs.base + "-" + desk.legs.quote + "-" + desk.requestedDate + ".csv";
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
});
load(new URLSearchParams([...new URLSearchParams(location.search)].filter(([key]) =>
  ["base", "quote", "date", "horizon"].includes(key))), true);
