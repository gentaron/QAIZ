/*
 * QAIZ の静的ページ用スクリプト。同一オリジンの API を読む。
 * API の文字列はテキストノードとしてしか入れない (HTML として解釈させない)。
 */
(() => {
  "use strict";

  const $ = (sel) => document.querySelector(sel);
  function el(tag, attrs, ...kids) {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v === null || v === undefined || v === false) continue;
      if (k === "class") n.className = v;
      else n.setAttribute(k, String(v));
    }
    for (const k of kids.flat()) {
      if (k === null || k === undefined || k === false) continue;
      n.append(k instanceof Node ? k : document.createTextNode(String(k)));
    }
    return n;
  }
  const jst = (iso) => {
    if (!iso) return "未確認";
    const d = new Date(iso);
    return Number.isFinite(d.getTime())
      ? d.toLocaleString("ja-JP", { timeZone: "Asia/Tokyo", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })
      : "未確認";
  };
  /** https の URL だけをリンクにする。それ以外は文字として出す */
  function safeLink(url, text) {
    try {
      const u = new URL(url);
      if (u.protocol === "https:") return el("a", { href: u.href, rel: "noopener noreferrer", target: "_blank" }, text || u.hostname);
    } catch { /* 文字で出す */ }
    return document.createTextNode(text || String(url || ""));
  }
  async function getJson(path) {
    const res = await fetch(path, { cache: "no-store", headers: { Accept: "application/json" } });
    if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
    return res.json();
  }
  function fail(target, err) {
    target.replaceChildren(el("p", { class: "muted" }, `読み込めませんでした (${err.message})。時間をおいて再読み込みしてください。`));
  }

  /* ---------- 暦 ---------- */
  async function renderAlmanac() {
    const box = $("#almanac");
    if (!box) return;
    try {
      const a = await getJson("/api/almanac");
      const moon = a.sky?.moon ?? {};
      const term = a.sky?.solarTerm ?? {};
      const planets = Array.isArray(a.sky?.planets) ? a.sky.planets : [];
      box.replaceChildren(
        el("div", { class: "cards" },
          el("div", { class: "card" },
            el("h3", {}, "月"),
            el("dl", { class: "kv" },
              el("dt", {}, "月相"), el("dd", {}, moon.phaseName ?? "—"),
              el("dt", {}, "輝面比"), el("dd", {}, Number.isFinite(moon.illumination) ? `${Math.round(moon.illumination * 100)}%` : "—"),
              el("dt", {}, "月齢"), el("dd", {}, Number.isFinite(moon.ageDays) ? moon.ageDays.toFixed(1) : "—"),
            ),
            el("ul", { class: "plain small" }, (moon.nextPhases ?? []).map((p) => el("li", {}, `${p.label}: ${jst(p.at)}`))),
          ),
          el("div", { class: "card" },
            el("h3", {}, "二十四節気"),
            el("dl", { class: "kv" },
              el("dt", {}, "現在"), el("dd", {}, term.current?.name ?? "—"),
              el("dt", {}, "次"), el("dd", {}, term.next ? `${term.next.name} (${jst(term.next.at)})` : "—"),
            ),
          ),
          el("div", { class: "card" },
            el("h3", {}, "惑星"),
            el("ul", { class: "plain small" }, planets.map((p) =>
              el("li", {}, `${p.nameJa ?? p.id}: ${p.sign ?? "—"}${p.retrograde ? " (逆行中)" : ""}${p.nextStation ? ` / 次の留 ${jst(p.nextStation.at)}` : ""}`))),
          ),
        ),
        el("p", { class: "muted small" }, a.method ?? ""),
      );
    } catch (e) { fail(box, e); }
  }

  /* ---------- 予定 ---------- */
  async function renderCalendar() {
    const box = $("#calendar");
    if (!box) return;
    try {
      const c = await getJson("/api/calendar?days=30");
      const rows = (Array.isArray(c.schedule) ? c.schedule : []).filter((r) => r.status !== "past");
      box.replaceChildren(
        el("div", { class: "table-wrap" },
          el("table", {},
            el("thead", {}, el("tr", {}, el("th", {}, "日時 (日本時間)"), el("th", {}, "地域"), el("th", {}, "予定"), el("th", {}, "一次資料"))),
            el("tbody", {}, rows.length ? rows.map((r) => el("tr", {},
              el("td", {}, r.at ? jst(r.at) : `${r.date} (時刻未確認)`),
              el("td", {}, r.region ?? ""),
              el("td", {}, r.title ?? ""),
              el("td", {}, r.sourceUrl ? safeLink(r.sourceUrl) : "—"),
            )) : el("tr", {}, el("td", { colspan: 4 }, "この期間に登録済みの予定はありません (登録範囲外の可能性があります)。"))),
          ),
        ),
        el("p", { class: "muted small" }, c.source?.verify ?? ""),
      );
    } catch (e) { fail(box, e); }
  }

  /* ---------- 権利台帳 ---------- */
  const badge = (status) => el("span", { class: `badge ${status}` }, {
    cleared: "許諾確認済み", unverified: "未確認 (停止)", blocked: "停止", open: "公開中", closed: "停止中",
  }[status] ?? status);

  async function renderRights() {
    const box = $("#rights");
    if (!box) return;
    try {
      const r = await getJson("/api/compliance");
      const s = r.summary ?? {};
      box.replaceChildren(
        el("div", { class: "notice" },
          el("p", {}, `登録しているデータ源 ${s.sources ?? 0} 件のうち、所有者が許諾を確認したもの: ${s.cleared ?? 0} 件。`),
          el("p", {}, `公開中の API: ${(s.surfacesOpen ?? []).join(", ") || "なし"}`),
          el("p", { class: "muted small" }, `台帳の更新日: ${r.registryUpdatedAt ?? "—"} / 方針: ${r.policy ?? "—"}`),
        ),
        el("h2", {}, "データ源"),
        el("div", { class: "table-wrap" },
          el("table", {},
            el("thead", {}, el("tr", {}, ["データ源", "状態", "用途", "取得", "公開", "確認日"].map((h) => el("th", {}, h)))),
            el("tbody", {}, (r.sources ?? []).map((x) => el("tr", {},
              el("td", {}, x.name),
              el("td", {}, badge(x.licenseStatus)),
              el("td", {}, (x.usedFor ?? []).join(", ")),
              el("td", {}, x.effective?.collect ? "可" : "停止"),
              el("td", {}, x.effective?.publish ? "可" : "停止"),
              el("td", {}, x.reviewedAt ?? "未確認"),
            ))),
          ),
        ),
        el("h2", {}, "機能ごとの確認"),
        el("ul", { class: "plain" }, Object.entries(r.features ?? {}).map(([k, f]) =>
          el("li", {}, badge(f.status), " ", el("strong", {}, k)))),
        el("h2", {}, "公開面 (API)"),
        el("div", { class: "table-wrap" },
          el("table", {},
            el("thead", {}, el("tr", {}, ["パス", "内容", "状態", "理由"].map((h) => el("th", {}, h)))),
            el("tbody", {}, (r.surfaces ?? []).map((x) => el("tr", {},
              el("td", {}, el("code", {}, x.path)),
              el("td", {}, x.label),
              el("td", {}, badge(x.open ? "open" : "closed")),
              el("td", { class: "small" }, (x.reasons ?? []).join(" / ") || "—"),
            ))),
          ),
        ),
      );
    } catch (e) { fail(box, e); }
  }

  /* ---------- トップの状態表示 ---------- */
  function prepareTheme() {
    const picker = $("#theme-choice");
    const choices = ["system", "light", "dark"];
    const root = document.documentElement;
    let theme = "system";
    try {
      const stored = localStorage.getItem("qaiz.theme");
      if (choices.includes(stored)) theme = stored;
    } catch { /* continue with the system theme */ }
    const apply = (value) => {
      if (value === "system") delete root.dataset.theme;
      else root.dataset.theme = value;
    };
    apply(theme);
    if (!picker) return;
    picker.value = theme;
    picker.closest("label").hidden = false;
    picker.addEventListener("change", () => {
      apply(picker.value);
      try { localStorage.setItem("qaiz.theme", picker.value); } catch { /* theme remains set for this page */ }
    });
  }

  function prepareNavigation() {
    const nav = $(".market-nav");
    if (!nav) return;
    const links = [...nav.querySelectorAll("a")];
    const sync = () => {
      const target = window.location.hash || "#overview";
      for (const link of links) {
        if (link.getAttribute("href") === target) link.setAttribute("aria-current", "location");
        else link.removeAttribute("aria-current");
      }
    };
    window.addEventListener("hashchange", sync);
    sync();
  }

  const DAY = 86_400_000;
  const toDay = (time) => new Date(time).toISOString().slice(0, 10);
  const shortDate = (day) => day.slice(5).split("-").map(Number).join("/");

  function timelineBuckets(items, days, today) {
    const first = Date.parse(today) - (days - 6) * DAY;
    const buckets = Array.from({ length: days }, (_, i) => ({ day: toDay(first + i * DAY), reports: 0, plans: 0 }));
    const dates = new Map(buckets.map((row) => [row.day, row]));
    for (const item of items) {
      const published = item.state === "published";
      const bucket = dates.get(published ? item.publishedOn : item.eventEndOn);
      if (bucket) {
        if (published) bucket.reports++;
        else bucket.plans++;
      }
    }
    return buckets;
  }

  function plotTimeline(canvas, buckets, today) {
    const region = canvas.getBoundingClientRect();
    if (region.width < 1 || region.height < 1) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(region.width * dpr);
    canvas.height = Math.round(region.height * dpr);
    const g = canvas.getContext("2d");
    if (!g) return;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    const css = getComputedStyle(canvas);
    const blue = css.getPropertyValue("--brand-blue").trim();
    const future = css.getPropertyValue("--plot-future").trim();
    const grid = css.getPropertyValue("--plot-grid").trim();
    const text = css.getPropertyValue("--detail").trim();
    const padLeft = 23, padRight = 6, padTop = 12, padBottom = 25;
    const width = region.width - padLeft - padRight;
    const height = region.height - padTop - padBottom;
    const bottom = padTop + height;
    const topCount = Math.max(1, ...buckets.map(({ reports, plans }) => reports + plans));
    const step = width / buckets.length;
    const barWidth = Math.max(3, Math.min(14, step * 0.6));
    const stride = Math.max(1, Math.ceil(buckets.length / Math.max(3, Math.floor(width / 48))));
    g.font = "11px system-ui";
    g.lineWidth = 1;
    g.textAlign = "right";
    g.textBaseline = "middle";
    for (let n = 0; n <= topCount; n += Math.max(1, Math.ceil(topCount / 4))) {
      const y = Math.round(bottom - n / topCount * height) + .5;
      g.strokeStyle = grid;
      g.beginPath(); g.moveTo(padLeft, y); g.lineTo(region.width - padRight, y); g.stroke();
      g.fillStyle = text;
      g.fillText(String(n), padLeft - 6, y);
    }
    const xAt = (i) => padLeft + step * (i + 0.5);
    const nowIndex = buckets.findIndex((row) => row.day === today);
    if (nowIndex >= 0) {
      g.save();
      g.setLineDash([3, 4]);
      g.strokeStyle = text;
      g.beginPath(); g.moveTo(xAt(nowIndex), padTop); g.lineTo(xAt(nowIndex), bottom); g.stroke();
      g.restore();
    }
    g.textAlign = "center";
    g.textBaseline = "top";
    buckets.forEach((row, i) => {
      const x = xAt(i);
      const reports = row.reports / topCount * height;
      const plans = row.plans / topCount * height;
      if (reports) {
        g.fillStyle = blue;
        g.fillRect(x - barWidth / 2, bottom - reports, barWidth, reports);
      }
      if (plans) {
        g.fillStyle = future;
        g.fillRect(x - barWidth / 2, bottom - reports - plans, barWidth, plans);
      }
      if (i % stride === 0) {
        g.fillStyle = text;
        g.fillText(shortDate(row.day), Math.max(padLeft, Math.min(region.width - 16, x)), bottom + 8);
      }
    });
  }

  function renderObservationTimeline(feed) {
    const canvas = $("#timeline-canvas");
    if (!canvas) return;
    const group = $("#timeline-range");
    const period = $("#timeline-period");
    const count = $("#timeline-count");
    const waiting = $("#timeline-empty");
    const values = $("#timeline-values");
    const valuesList = $("#timeline-values-list");
    const legend = $("#timeline-legend");
    const today = toDay(Date.now() + 8 * 3_600_000);
    let days = 14;
    let buckets = [];
    const redraw = () => plotTimeline(canvas, buckets, today);
    const render = () => {
      buckets = timelineBuckets(feed.items, days, today);
      const nonzero = buckets.filter((row) => row.plans || row.reports);
      const amount = nonzero.reduce((n, row) => n + row.plans + row.reports, 0);
      count.textContent = amount;
      period.textContent = shortDate(buckets[0].day) + "〜" + shortDate(buckets.at(-1).day) + " · 日別件数";
      canvas.hidden = !amount;
      waiting.hidden = !!amount;
      waiting.textContent = "この期間に日付のある観測はありません。";
      legend.hidden = !amount;
      values.hidden = !amount;
      valuesList.replaceChildren(...nonzero.map(({ day, reports, plans }) =>
        el("li", {}, shortDate(day) + " · 公表 " + reports + "件 / 予定・結果未確認 " + plans + "件")));
      canvas.setAttribute("aria-label", period.textContent + "。公表済みと予定を合わせて" + amount + "件。");
      if (amount) redraw();
    };
    group.hidden = false;
    for (const button of group.querySelectorAll("button")) {
      button.addEventListener("click", () => {
        days = Number(button.dataset.window);
        for (const control of group.querySelectorAll("button")) control.setAttribute("aria-pressed", String(control === button));
        render();
      });
    }
    render();
    if (typeof ResizeObserver === "function") new ResizeObserver(redraw).observe(canvas);
    $("#theme-choice")?.addEventListener("change", redraw);
    window.matchMedia?.("(prefers-color-scheme: dark)").addEventListener?.("change", redraw);
  }

  async function renderObservations() {
    const box = $("#observation-list");
    if (!box) return;
    const status = $("#observation-status");
    const filters = $("#observation-filters");
    const categories = { economy: "経済", technology: "技術", science: "科学", trade: "貿易", energy: "資源" };
    const labels = { scheduled: "予定", published: "公表済み", "pending-confirmation": "結果未確認" };
    try {
      const feed = await getJson("/api/observations");
      if (feed.schema !== "qaiz.observations/1") throw new Error("invalid feed");
      if (feed.status === "stale") {
        status.textContent = "更新された観測はありません。";
        $("#timeline-empty").textContent = "新しい観測が入ると、ここに日別の件数を表示します。";
        return;
      }
      if (feed.status !== "ok") throw new Error("feed unavailable");
      status.textContent = "資料確認 " + feed.reviewedOn;
      $("#dashboard-observation-count").textContent = feed.items.length;
      renderObservationTimeline(feed);
      const selected = [...feed.items].sort((a, b) => {
        const when = (row) => row.publishedOn || row.eventEndOn || "";
        return when(b).localeCompare(when(a));
      });
      let topic = "", showAll = false;
      function show() {
        const rows = selected.filter((item) => !topic || item.category === topic);
        box.replaceChildren(...(showAll ? rows : rows.slice(0, 4)).map((item) => el("article", {},
          el("p", { class: "panel-subtitle" },
            [categories[item.category], labels[item.state], item.publishedOn || item.eventEndOn].filter(Boolean).join(" · ")),
          el("h3", {}, item.title),
          el("p", {}, item.summary),
          el("details", {}, el("summary", {}, "確認する点"), el("p", {}, item.nextCheck)),
          safeLink(item.url, item.publisher + "の原典"),
        )));
        if (rows.length > 4) {
          const button = el("button", { type: "button" }, showAll ? "一覧をたたむ" : "残り" + (rows.length - 4) + "件を表示");
          button.addEventListener("click", () => { showAll = !showAll; show(); });
          box.append(button);
        }
      }
      if (selected.length) {
        filters.hidden = false;
        for (const [id, name] of [["", "すべて"], ...Object.entries(categories)]) {
          if (id && !selected.some((item) => item.category === id)) continue;
          const button = el("button", { type: "button", "aria-pressed": String(!id) }, name);
          button.addEventListener("click", () => {
            topic = id;
            showAll = false;
            for (const control of filters.querySelectorAll("button")) control.setAttribute("aria-pressed", String(control === button));
            show();
          });
          filters.append(button);
        }
      }
      show();
    } catch {
      status.textContent = "観測の読み込みに失敗しました。";
      $("#timeline-empty").textContent = "観測を読み込めません。";
    }
  }

  function plotReferenceHistory(canvas, points, format) {
    const { width, height } = canvas.getBoundingClientRect();
    if (width < 90 || height < 90) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    const g = canvas.getContext("2d");
    if (!g) return;
    const css = getComputedStyle(canvas);
    const left = 56, right = width - 12, top = 15, bottom = height - 26;
    const values = points.map((point) => point.value).filter(Number.isFinite);
    const low = Math.min(...values), high = Math.max(...values);
    const pad = Math.max((high - low) * 0.13, high * 0.0001);
    const min = low - pad, max = high + pad;
    const first = Date.parse(points[0].date), last = Date.parse(points.at(-1).date);
    const x = (date) => left + ((Date.parse(date) - first) / (last - first)) * (right - left);
    const y = (value) => bottom - ((value - min) / (max - min)) * (bottom - top);
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.font = "11px system-ui";
    g.fillStyle = css.getPropertyValue("--detail").trim();
    g.strokeStyle = css.getPropertyValue("--plot-grid").trim();
    g.textAlign = "right";
    g.textBaseline = "middle";
    for (let tick = 0; tick < 5; tick++) {
      const value = min + (max - min) * tick / 4;
      const level = y(value);
      g.beginPath(); g.moveTo(left, level); g.lineTo(right, level); g.stroke();
      g.fillText(format.format(value), left - 6, level);
    }
    g.textAlign = "center";
    g.textBaseline = "top";
    for (const index of [0, Math.floor(points.length / 2), points.length - 1]) {
      const { date } = points[index];
      g.fillText(shortDate(date), Math.min(right - 11, x(date)), bottom + 7);
    }
    const blue = css.getPropertyValue("--brand-blue").trim();
    g.strokeStyle = blue;
    g.lineWidth = 2;
    g.beginPath();
    let ongoing = false;
    for (const { date, value } of points) {
      if (!Number.isFinite(value)) { ongoing = false; continue; }
      if (ongoing) g.lineTo(x(date), y(value));
      else g.moveTo(x(date), y(value));
      ongoing = true;
    }
    g.stroke();
    g.fillStyle = blue;
    for (const { date, value } of points) {
      if (!Number.isFinite(value)) continue;
      g.beginPath(); g.arc(x(date), y(value), 2, 0, Math.PI * 2); g.fill();
    }
  }

  async function renderReferenceHistory(rightsRequest) {
    const view = $("#reference-history-view");
    if (!view) return;
    try {
      const rights = await rightsRequest;
      const report = rights.surfaces?.find((surface) => surface.path === "/api/reference-rates/history");
      if (report?.open !== true) return;
      const data = await getJson("/api/reference-rates/history");
      if (data.schema !== "qaiz.reference-rates-history/1" || !Array.isArray(data.series)) return;
      const currency = $("#reference-history-currency");
      const days = $("#reference-history-days");
      const canvas = $("#reference-history-canvas");
      const latest = $("#reference-history-latest");
      const values = $("#reference-history-values");
      const table = values.querySelector(".table-wrap");
      const today = Date.parse(data.retrievedAt.slice(0, 10));
      let points = [];
      let format;
      const draw = () => { if (!canvas.hidden) plotReferenceHistory(canvas, points, format); };
      const render = () => {
        const from = today - (Number(days.value) - 1) * DAY;
        points = (data.series.find((s) => s.currency === currency.value)?.points ?? [])
          .filter((point) => Date.parse(point.date) >= from);
        const observed = points.filter((point) => Number.isFinite(point.value));
        const last = observed.at(-1);
        const digits = currency.value === "JPY" ? 2 : 4;
        format = new Intl.NumberFormat("ja-JP", { maximumFractionDigits: digits });
        canvas.hidden = observed.length < 2;
        values.hidden = !points.length;
        const stale = last && today - Date.parse(last.date) > 5 * DAY;
        latest.textContent = last ? format.format(last.value) + " " + currency.value + " / 1 EUR · " +
          last.date + (stale ? " · 最終公表から5日超" : "") : "選択期間に公表値がありません。";
        canvas.setAttribute("aria-label", currency.value + "対ユーロの参考為替、過去" + days.value + "日");
        table.replaceChildren(el("table", {},
          el("thead", {}, el("tr", {}, el("th", { scope: "col" }, "観測日"),
            el("th", { scope: "col" }, currency.value + " / 1 EUR"))),
          el("tbody", {}, [...points].reverse().map(({ date, value }) =>
            el("tr", {}, el("td", {}, date), el("td", {}, Number.isFinite(value) ? format.format(value) : "欠損"))))));
        draw();
      };
      view.hidden = false;
      render();
      currency.addEventListener("change", render);
      days.addEventListener("change", render);
      if (typeof ResizeObserver === "function") new ResizeObserver(draw).observe(canvas);
      $("#theme-choice")?.addEventListener("change", draw);
      window.matchMedia?.("(prefers-color-scheme: dark)").addEventListener?.("change", draw);
    } catch {
      view.hidden = true;
    }
  }

  async function renderReferenceRates(rightsRequest) {
    const box = $("#reference-rate-table");
    if (!box) return;
    try {
      const rights = await rightsRequest;
      const report = rights.surfaces?.find((surface) => surface.path === "/api/reference-rates");
      if (report?.open !== true) return;
      const data = await getJson("/api/reference-rates");
      if (data.schema !== "qaiz.reference-rates/1" || !Array.isArray(data.rates)) throw new Error("invalid response");
      const number = new Intl.NumberFormat("ja-JP", { maximumFractionDigits: 6 });
      const change = new Intl.NumberFormat("ja-JP", { signDisplay: "exceptZero", maximumFractionDigits: 2 });
      const headings = ["通貨", "1 EUR", "観測日", "前回公表日", "前回比", "状態"];
      const comparable = data.rates.filter((row) => Number.isFinite(row.changePct) && !row.stale);
      const scale = Math.max(0.01, ...comparable.map((row) => Math.abs(row.changePct)));
      const chart = comparable.length ? el("div", {},
        el("h3", {}, "前回公表比"),
        el("ul", { class: "dash-chart" }, comparable.map((row) => el("li", {},
          el("span", {}, row.currency),
          el("meter", { min: 0, max: scale, value: Math.abs(row.changePct),
            "aria-label": row.currency + "の変化幅の絶対値" }),
          el("strong", {}, change.format(row.changePct) + "%"),
        ))),
      ) : null;
      box.hidden = false;
      box.replaceChildren(chart, el("div", { class: "table-wrap" }, el("table", {},
        el("thead", {}, el("tr", {}, headings.map((label) => el("th", { scope: "col" }, label)))),
        el("tbody", {}, data.rates.map((row) => el("tr", {},
          el("th", { scope: "row" }, row.currency),
          el("td", {}, Number.isFinite(row.rate) ? number.format(row.rate) : "—"),
          el("td", {}, row.observedOn ?? "—"),
          el("td", {}, row.previousObservedOn ?? "—"),
          el("td", {}, Number.isFinite(row.changePct) ? change.format(row.changePct) + "%" : "—"),
          el("td", {}, row.rate === null ? "欠損" : row.stale ? "公表から5日超" : "公表値"),
        ))),
      )), el("p", { class: "small muted" }, "取得 ", jst(data.retrievedAt), " (JST) · 出典 ",
        safeLink(data.source?.url, data.source?.name), " · 参考値"));
    } catch {
      box.hidden = true;
    }
  }

  function renderMarketContext(context) {
    const status = $("#market-observation-status");
    const list = $("#market-observation-list");
    if (!status || !list) return;
    if (context?.status !== "current") {
      status.textContent = "確認期間内の市場情報はありません。";
      return;
    }
    const recent = context.items.filter((item) => item.state === "reported");
    const calendar = context.items.filter((item) => item.state !== "reported");
    status.textContent = "公表済み " + recent.length + "件 · 日程 " + calendar.length + "件 · 資料確認 " + context.reviewed_at.slice(0, 10);
    const groups = [
      ["公表済み", [...recent].sort((a, b) => b.date.localeCompare(a.date)), true],
      ["公表日程", [...calendar].sort((a, b) => a.date.localeCompare(b.date)), false],
    ];
    list.replaceChildren(...groups.map(([label, items, open]) =>
      el("details", { class: "market-observation-group", open }, el("summary", {}, label + " " + items.length + "件"),
        items.map((item) => el("article", {},
          el("p", { class: "panel-subtitle" }, [item.region, item.topic, item.date,
            item.state === "pending-confirmation" ? "結果未確認" : ""].filter(Boolean).join(" · ")),
          el("h3", {}, item.title), el("p", {}, item.fact),
          el("p", { class: "small" }, el("strong", {}, "次に見る点"), " " + item.nextCheck),
          safeLink(item.url, item.publisher + "の原典")))),
    ));
  }

  function formatMarketBriefing(analysis, observations, charts) {
    const text = (node) => node.textContent.replace(/\s+/g, " ").trim();
    const texts = (root, selector) => Array.from(root.querySelectorAll(selector), text);
    const links = (root) => Array.from(root.querySelectorAll("a[href]"), (link) => text(link) + "　" + link.href);
    const blocks = [
      ["QAIZ｜市場分析", ...texts(analysis, "time, .analysis-headline, .analysis-lead")],
      ...Array.from(analysis.querySelectorAll(".analysis-cards > details"), (card) => [
        texts(card, "summary > span").join("｜"),
        ...texts(card, ".analysis-detail p"), ...links(card),
      ]),
      texts(analysis, ".analysis-note"),
      texts(observations, "h2, #market-observation-status"),
    ];
    for (const group of observations.querySelectorAll(".market-observation-group")) {
      blocks.push(texts(group, "summary"));
      for (const item of group.querySelectorAll("article")) {
        blocks.push([...texts(item, "h3, p"), ...links(item)]);
      }
    }
    blocks.push(["市場チャート", ...Array.from(charts.querySelectorAll(".market-chart"), (figure) =>
      [...texts(figure, "h3"), ...links(figure)].join("｜"))]);
    blocks.push(links(charts.querySelector(".analysis-actions")));
    blocks.push(["QAIZ " + new URL("/#market-analysis", location.origin).href]);
    return blocks.map((lines) => lines.join("\n")).join("\n\n");
  }

  function prepareMarketCopy() {
    const button = $("#market-copy");
    if (!button) return;
    const analysis = $("#market-analysis");
    const observations = $("#market-observations");
    const charts = $("#reference-history");
    const status = $("#market-copy-status");
    const dialog = $("#market-copy-dialog");
    const textarea = $("#market-copy-text");

    button.hidden = false;
    button.addEventListener("click", async () => {
      const text = formatMarketBriefing(analysis, observations, charts);
      try {
        await navigator.clipboard.writeText(text);
        status.textContent = "市場情報をコピーしました。";
      } catch {
        status.textContent = "";
        textarea.value = text;
        dialog.showModal();
        textarea.focus();
        textarea.select();
      }
    });
  }

  async function renderQuestion() {
    const box = $("#question");
    if (!box) return;
    try {
      const r = await getJson("/api/1q/today");
      renderMarketContext(r.market_context);
      const day = el("p", { class: "small muted" }, `対象日 ${r.date} (UTC)`);
      if (r.abstained) {
        box.replaceChildren(day, el("p", {}, "今回は問いを見送ります。"),
          el("p", { class: "muted" }, r.abstention_reason));
        return;
      }
      const q = r.items[0];
      const sections = [
        ["前提", q.assumption], ["観測された変化", q.what_changed],
        ["この問いを立てる理由", q.why_it_matters], ["反論", q.counterargument],
        ["反証条件", q.falsification], ["次に見る観測", q.next_observation],
      ];
      const sources = q.evidence.map((e) => el("li", {}, safeLink(e.original_url, e.title),
        ` (${e.evidence_status} / 初観測 ${jst(e.first_seen_at)})`));
      box.replaceChildren(day, el("h3", {}, q.text),
        el("dl", {}, sections.flatMap(([label, value]) => [el("dt", {}, label), el("dd", {}, value)])),
        el("h4", {}, "根拠"), el("ul", {}, sources),
        el("h4", {}, "未確認事項"), el("ul", {}, q.unknowns.map((item) => el("li", {}, item))));
    } catch (e) {
      fail(box, e);
      const status = $("#market-observation-status");
      if (status) status.textContent = "市場の公表情報を読み込めませんでした。";
    }
  }

  prepareTheme();
  prepareNavigation();
  renderObservations();
  if ($("#reference-history-view") || $("#reference-rate-table")) {
    const rightsRequest = getJson("/api/compliance");
    renderReferenceHistory(rightsRequest);
    renderReferenceRates(rightsRequest);
  }
  renderQuestion().finally(prepareMarketCopy);
  async function renderSourceDirectory() {
    const root = $("#source-directory");
    if (!root) return;
    const form = $("#source-filter");
    const category = $("#source-category");
    const query = $("#source-query");
    const previous = $("#source-prev");
    const next = $("#source-next");
    const result = $("#source-results");
    const status = $("#source-status");
    const size = 6;
    let serial = 0;
    let current = 0;
    let nextOffset = null;
    let applied = {};

    const sourceLink = (entry) => {
      const url = new URL(entry.url);
      if (url.protocol !== "https:" || url.username || url.password) throw new Error("invalid source link");
      return el("a", { href: url.href, rel: "noreferrer" }, entry.publisher);
    };

    async function load(offset) {
      const request = ++serial;
      previous.disabled = next.disabled = true;
      result.setAttribute("aria-busy", "true");
      try {
        const params = new URLSearchParams({ ...applied, limit: String(size), offset: String(offset) });
        const data = await getJson("/api/sources?" + params);
        if (request !== serial) return;
        if (data.mode !== "primary-links") throw new Error("unknown directory");
        if (category.options.length === 1) {
          const metric = $("#dashboard-source-count");
          if (metric) metric.textContent = data.total;
          for (const topic of data.categories) {
            category.append(el("option", { value: topic.id }, `${topic.label}（${topic.count}）`));
          }
        }
        form.hidden = false;
        current = data.offset;
        nextOffset = data.nextOffset;
        previous.disabled = current === 0;
        next.disabled = nextOffset === null;
        status.textContent = data.items.length
          ? `${data.total}件中 ${current + 1}〜${current + data.items.length}件 · 確認 ${data.reviewedOn}`
          : "該当する資料がありません。";
        const names = new Map(data.categories.map((topic) => [topic.id, topic.label]));
        result.replaceChildren(...data.items.map((entry) => el("article", {},
          el("p", { class: "panel-subtitle" }, `${names.get(entry.category)} · ${entry.region}`),
          el("h3", {}, sourceLink(entry)),
          el("p", {}, entry.coverage),
        )));
      } catch {
        if (request !== serial) return;
        result.replaceChildren();
        status.textContent = "資料一覧を表示できません。下のJSONリンクで確認できます。";
      } finally {
        if (request === serial) result.removeAttribute("aria-busy");
      }
    }

    const filter = () => {
      applied = { category: category.value, q: query.value.trim() };
      load(0);
    };
    form.addEventListener("submit", (event) => { event.preventDefault(); filter(); });
    category.addEventListener("change", filter);
    previous.addEventListener("click", () => load(Math.max(0, current - size)));
    next.addEventListener("click", () => { if (nextOffset !== null) load(nextOffset); });
    await load(0);
  }

  renderSourceDirectory();
  renderAlmanac();
  renderCalendar();
  renderRights();
})();
