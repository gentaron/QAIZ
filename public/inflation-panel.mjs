import { calculateDynamics, demoInflation, readEurostatTsv, summarizeWorld } from "./inflation-model.mjs";
import { readGlobalInflation } from "./inflation-import.mjs";

const root = document.getElementById("inflation-dynamics");
if (root) {
  const $ = (select) => root.querySelector(select);
  const file = $("#inflation-file");
  const demo = $("#inflation-demo");
  const region = $("#inflation-region");
  const metric = $("#inflation-metric");
  const period = $("#inflation-period");
  const canvas = $("#inflation-chart");
  const status = $("#inflation-status");
  const table = $("#inflation-months");
  const breakdown = $("#inflation-breakdown");
  const source = $("#inflation-source");
  const format = new Intl.NumberFormat("ja-JP", { maximumFractionDigits: 2 });
  const labels = {
    annual: ["総合前年比", "%"], velocity: ["変化速度", "対数pt/月"],
    acceleration: ["加速度", "対数pt/月²"], breadth: ["値上がりの広がり", "%"],
    dispersion: ["分類別上昇率のばらつき（IQR）", "対数pt"], accelerationZ: ["加速度の頑健Zスコア", ""],
  };
  const world = "__WORLD__";
  let datasets, rows, overview, hasDivisions, request = 0;
  const cache = new Map();
  const dynamics = (key) => {
    if (!cache.has(key)) cache.set(key, calculateDynamics(datasets.get(key)));
    return cache.get(key);
  };
  const display = (value) => value === null ? "—" : format.format(value);
  const cells = (values) => {
    const tr = document.createElement("tr");
    for (const value of values) {
      const td = document.createElement("td");
      td.textContent = value;
      tr.append(td);
    }
    return tr;
  };

  function draw() {
    const ctx = canvas.getContext("2d");
    const { width, height } = canvas.getBoundingClientRect();
    if (!ctx || width < 160 || height < 100 || !rows) return;
    const key = metric.value;
    const slice = rows.slice(-Number(period.value));
    const points = slice.map(row => row[key]);
    const numeric = points.filter(n => n !== null);
    const scale = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(width * scale);
    canvas.height = Math.round(height * scale);
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    const css = getComputedStyle(root);
    const ink = css.getPropertyValue("--detail").trim();
    const accent = css.getPropertyValue("--brand-blue").trim();
    const axes = css.getPropertyValue("--stroke").trim();
    ctx.fillStyle = ink;
    ctx.font = "12px system-ui";
    ctx.textAlign = "left";
    canvas.setAttribute("aria-label", labels[key].join(" ") + "。数値は直近データ表でも確認できます");
    if (!numeric.length) {
      ctx.fillText("表示できる値がありません。期間・元データを確認してください。", 8, 32, width - 16);
      return;
    }
    const low = Math.min(0, ...numeric), high = Math.max(0, ...numeric);
    const span = Math.max(high - low, 0.02);
    const min = key === "breadth" ? 0 : low - span * 0.08;
    const max = key === "breadth" ? 100 : high + span * 0.08;
    const left = 54, right = width - 10, top = 14, bottom = height - 30;
    const x = (i) => left + i * (right - left) / Math.max(points.length - 1, 1);
    const y = (value) => bottom - (value - min) / (max - min) * (bottom - top);
    ctx.textAlign = "right";
    ctx.textBaseline = "middle";
    for (let i = 0; i <= 4; i++) {
      const tick = min + (max - min) * i / 4;
      ctx.strokeStyle = axes;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(left, y(tick));
      ctx.lineTo(right, y(tick));
      ctx.stroke();
      ctx.fillText(display(tick), left - 7, y(tick));
    }
    ctx.textBaseline = "top";
    for (const i of new Set([0, Math.floor(slice.length / 2), slice.length - 1])) {
      ctx.textAlign = i === 0 ? "left" : "right";
      ctx.fillText(slice[i].month, x(i), bottom + 7);
    }
    ctx.strokeStyle = accent;
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    let connected = false;
    for (const [i, value] of points.entries()) {
      if (value === null) { connected = false; continue; }
      if (connected) ctx.lineTo(x(i), y(value));
      else ctx.moveTo(x(i), y(value));
      connected = true;
    }
    ctx.stroke();
    ctx.fillStyle = accent;
    for (const [i, value] of points.entries()) {
      if (value === null) continue;
      ctx.beginPath();
      ctx.arc(x(i), y(value), 2, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  function render() {
    const worldwide = region.value === world;
    if (worldwide && overview === null) {
      const areas = [...datasets.keys()].filter(code => code !== "XM");
      overview = summarizeWorld(areas.map(dynamics));
    }
    rows = worldwide && overview.length ? overview : dynamics(worldwide ? datasets.keys().next().value : region.value);
    const latest = rows.at(-1);
    $("#inflation-latest-month").textContent = latest.month + (latest.flags ? " · Eurostatフラグ " + latest.flags : "");
    $("#inflation-breadth-label").textContent = worldwide ? "値上がりした国・地域" : "値上がりの広がり";
    $("#inflation-coverage-title").textContent = worldwide ? "有効な国・地域数" : "有効分類";
    $("#inflation-world-note").hidden = !worldwide;
    $("#inflation-regional-note").hidden = hasDivisions || worldwide;
    $("#inflation-breakdown-section").hidden = worldwide || !hasDivisions;
    for (const key of ["annual", "acceleration", "breadth", "accelerationZ"]) {
      const value = latest[key];
      $("#inflation-" + key).textContent = value === null ? "—" : [display(value), labels[key][1]].filter(Boolean).join(" ");
    }
    table.replaceChildren(...rows.slice(-12).reverse().map(row => cells([
      row.month, display(row.annual), display(row.velocity), display(row.acceleration),
      display(row.breadth), display(row.dispersion), display(row.accelerationZ),
      worldwide ? String(row.divisions) : hasDivisions ? row.divisions + "/13" : "—", row.flags || "—",
    ])));
    // 狭い画面では表の見出しが見えないので、各マスに名前を持たせる
    const names = [...table.closest("table").querySelectorAll("thead th")].map((th) => th.textContent);
    for (const tr of table.rows) [...tr.cells].forEach((td, i) => { td.dataset.label = names[i]; });
    const latestBreakdown = rows.findLast(row => row.components.length >= 11);
    $("#inflation-breakdown-heading").textContent = latestBreakdown
      ? "分類別変化 · " + latestBreakdown.month : "分類別変化 · データなし";
    breakdown.replaceChildren(...[...(latestBreakdown?.components ?? [])].sort((a, b) => b.value - a.value)
      .map(item => cells([item.label, display(item.value)])));
    draw();
  }

  function load(data, caption, names = new Map(), global = false) {
    datasets = data;
    cache.clear();
    overview = null;
    hasDivisions = !global;
    source.textContent = caption;
    const sorted = [...data.keys()].sort((a, b) => (names.get(a) ?? a).localeCompare(names.get(b) ?? b));
    const options = sorted.map(code => new Option(code === "DEMO" ? "架空データ" : names.has(code) ? names.get(code) + " (" + code + ")" : code, code));
    if (global && data.size >= 10) options.unshift(new Option("世界 · 収録国・地域の中央値", world));
    region.replaceChildren(...options);
    $("#inflation-region-count").textContent = global ? data.size + "の国・地域の系列を取り込みました。" : "";
    if (!global) {
      for (const preferred of ["EA21", "EA20", "EU27_2020"]) {
        if (data.has(preferred)) { region.value = preferred; break; }
      }
    }
    render();
  }

  function showDemo() {
    ++request;
    file.value = "";
    load(demoInflation(), "架空データ · 2018年1月〜2024年12月");
    status.textContent = "";
  }

  file.addEventListener("change", async () => {
    const selected = file.files[0];
    if (!selected) return;
    const current = ++request;
    status.textContent = "ファイルを読み込んでいます。";
    try {
      if (selected.size > 12 * 1024 * 1024) throw new Error("TSVは12 MB以下に絞ってください。");
      const loaded = /\.(?:xlsx|zip|csv)$/i.test(selected.name)
        ? await readGlobalInflation(selected)
        : { data: readEurostatTsv(await selected.text()), names: new Map(), label: "Eurostat HICP形式（2025年=100）" };
      if (current !== request) return;
      load(loaded.data, loaded.label + " · " + selected.name, loaded.names, Boolean(loaded.network));
      status.textContent = "選択ファイルの計算が完了しました。";
    } catch (error) {
      if (current === request) status.textContent = error.message;
    } finally {
      if (current === request) file.value = "";
    }
  });
  demo.addEventListener("click", showDemo);
  region.addEventListener("change", render);
  metric.addEventListener("change", draw);
  period.addEventListener("change", draw);
  if (typeof ResizeObserver === "function") new ResizeObserver(draw).observe(canvas);
  window.addEventListener("resize", draw);
  window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", draw);
  showDemo();
}
