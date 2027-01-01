/*
 * QAIZ の静的ページ用スクリプト。同一オリジンの API を読む。
 * API の文字列はテキストノードとしてしか入れない (HTML として解釈させない)。
 */
(() => {
  "use strict";

  const $ = (sel) => document.querySelector(sel);

  /* ---------- 言葉 ----------
   * ページの lang が日本語でないとき、先に読んだ /i18n/<言語>.js の対訳 (日本語の文 → その言語の文) を使う。
   * {0} {1} は差し込む値。対訳が無い文は日本語のまま出す (勝手な機械翻訳はしない) */
  const LANG = document.documentElement.lang || "ja", LOCALE = LANG === "ja" ? "ja-JP" : `${LANG}-u-nu-latn`;
  const t = (text, ...values) => (globalThis.QAIZ_WORDS?.[text] ?? text).replace(/\{(\d)\}/g, (_, i) => values[i] ?? "");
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
    const res = await fetch(path, { headers: { Accept: "application/json" } });
    if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
    return res.json();
  }
  /** 狭い画面で 1 行を 1 つの塊に組み替えるための表。見出しの名前を各マスにも持たせる */
  function stack(headings, rows, wide = [], cols = "") {
    return el("table", { class: `stack ${cols}` },
      el("thead", {}, el("tr", {}, headings.map((h) => el("th", { scope: "col" }, h)))),
      el("tbody", {}, rows.map((cells) => el("tr", {}, cells.map((c, i) =>
        el("td", { "data-label": headings[i], class: wide.includes(i) ? "wide" : null }, c))))));
  }
  function fail(target, err) {
    target.replaceChildren(el("p", { class: "muted" }, t("読み込めませんでした。時間をおいて、もう一度開いてください。")));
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
        el("div", { class: "sky" },
          el("div", {},
            el("h3", {}, "月"),
            el("dl", { class: "kv" },
              el("dt", {}, "月相"), el("dd", {}, moon.phaseName ?? "—"),
              el("dt", {}, "輝面比"), el("dd", {}, Number.isFinite(moon.illumination) ? `${Math.round(moon.illumination * 100)}%` : "—"),
              el("dt", {}, "月齢"), el("dd", {}, Number.isFinite(moon.ageDays) ? moon.ageDays.toFixed(1) : "—"),
            ),
            el("ul", {}, (moon.nextPhases ?? []).map((p) => el("li", {}, `${p.label} ${jst(p.at)}`))),
          ),
          el("div", {},
            el("h3", {}, "二十四節気"),
            el("dl", { class: "kv" },
              el("dt", {}, "現在"), el("dd", {}, term.current?.name ?? "—"),
              el("dt", {}, "次"), el("dd", {}, term.next ? `${term.next.name} (${jst(term.next.at)})` : "—"),
            ),
          ),
          el("div", {},
            el("h3", {}, "惑星"),
            el("ul", {}, planets.map((p) =>
              el("li", {}, `${p.nameJa ?? p.id} ${p.sign ?? "—"}${p.retrograde ? " (逆行中)" : ""}${p.nextStation ? ` / 次の留 ${jst(p.nextStation.at)}` : ""}`))),
          ),
        ),
        el("p", { class: "small" }, a.method ?? ""),
      );
    } catch (e) { fail(box, e); }
  }

  /* ---------- 予定 ---------- */
  const REGIONS = { US: "米国", JP: "日本", EU: "ユーロ圏", EA: "ユーロ圏", UK: "英国", GB: "英国", CN: "中国", CA: "カナダ", AU: "豪州", INT: "国際", GLOBAL: "世界" };
  const dayParts = (date) => {
    const d = new Date(`${date}T00:00:00Z`);
    return { day: d.getUTCDate(), month: d.getUTCMonth() + 1, week: "日月火水木金土"[d.getUTCDay()] };
  };
  const upcoming = (c) => (Array.isArray(c.schedule) ? c.schedule : []).filter((r) => r.status !== "past");

  async function renderCalendar() {
    const box = $("#calendar");
    if (!box) return;
    const range = $("#calendar-range");
    try {
      const c = await getJson("/api/calendar?days=30");
      const rows = upcoming(c);
      const show = (days) => {
        const limit = new Date(Date.parse(c.today) + days * 86_400_000).toISOString().slice(0, 10);
        const dates = new Map();
        for (const r of rows) if (r.date < limit) dates.set(r.date, [...(dates.get(r.date) ?? []), r]);
        box.replaceChildren(dates.size ? el("ol", { class: "agenda" }, [...dates].map(([date, items]) => {
          const p = dayParts(date);
          return el("li", {},
            el("div", { class: "date" }, el("time", { datetime: date }, el("span", { class: "num" }, p.day), ` ${p.month}月 (${p.week})`)),
            el("div", {}, items.map((r) => el("article", { class: r.focus ? "focus" : null },
              el("h3", {}, r.title ?? ""),
              el("p", {}, [r.time ? r.time : "時刻未確認", REGIONS[r.region] ?? r.region].filter(Boolean).join(" ")),
              r.watch?.length ? el("p", {}, `見るところ: ${r.watch.join("、")}`) : null,
              r.sourceUrl ? safeLink(r.sourceUrl, `${new URL(r.sourceUrl).hostname.replace(/^www\./, "")} で確かめる`) : null,
            ))));
        })) : el("p", {}, "この期間に登録済みの予定はありません。登録の範囲外にある場合もあります。"),
        el("p", { class: "small" }, c.source?.verify ?? ""));
      };
      for (const b of range.querySelectorAll("button")) b.addEventListener("click", () => {
        for (const x of range.querySelectorAll("button")) x.setAttribute("aria-pressed", String(x === b));
        show(Number(b.dataset.days));
      });
      show(30);
    } catch (e) { fail(box, e); }
  }

  /** 市場ページの先頭。次に来る注目の公表を 1 件だけ */
  async function renderNext() {
    const box = $("#next-event");
    if (!box) return;
    const put = (name, text) => { box.querySelector(`[data-next=${name}]`).textContent = text; };
    try {
      const rows = upcoming(await getJson("/api/calendar?days=30"));
      const r = rows.find((x) => x.focus) ?? rows[0];
      if (!r) { put("title", "30日以内に登録済みの公表はありません"); return; }
      const p = dayParts(r.date);
      put("day", p.day);
      put("when", `次の注目の公表\n${p.month}月${p.day}日 (${p.week}) ${r.time ?? ""}`);
      put("title", r.title);
    } catch { put("title", "予定の一覧を開く"); }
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
          el("p", { class: "small" }, `台帳の更新日: ${r.registryUpdatedAt ?? "—"} / 方針: ${r.policy ?? "—"}`),
        ),
        el("h2", {}, "データ源"),
        stack(["データ源", "状態", "取得", "公開", "用途", "確認日"], (r.sources ?? []).map((x) => [
          x.name, badge(x.licenseStatus), x.effective?.collect ? "可" : "停止", x.effective?.publish ? "可" : "停止",
          (x.usedFor ?? []).join(", ") || "—", x.reviewedAt ?? "未確認"]), [], "three"),
        el("h2", {}, "機能ごとの確認"),
        el("ul", { class: "plain" }, Object.entries(r.features ?? {}).map(([k, f]) =>
          el("li", {}, badge(f.status), " ", k))),
        el("h2", {}, "公開面 (API)"),
        stack(["パス", "内容", "状態", "理由"], (r.surfaces ?? []).map((x) => [
          el("code", {}, x.path), x.label, badge(x.open ? "open" : "closed"), (x.reasons ?? []).join(" / ") || "—"]), [3]),
      );
    } catch (e) { fail(box, e); }
  }

  /* ---------- 市場 ---------- */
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
    for (const button of group.querySelectorAll("button")) {
      button.addEventListener("click", () => {
        days = Number(button.dataset.window);
        for (const control of group.querySelectorAll("button")) control.setAttribute("aria-pressed", String(control === button));
        render();
      });
    }
    render();
    if (typeof ResizeObserver === "function") new ResizeObserver(redraw).observe(canvas);
    window.matchMedia?.("(prefers-color-scheme: dark)").addEventListener?.("change", redraw);
  }

  async function renderObservations() {
    const box = $("#observation-list");
    if (!box) return;
    const section = $("#observations");
    const status = $("#observation-status");
    const filters = $("#observation-filters");
    const categories = { economy: "経済", technology: "技術", science: "科学", trade: "貿易", energy: "資源" };
    const labels = { scheduled: "予定", published: "公表済み", "pending-confirmation": "結果未確認" };
    try {
      const feed = await getJson("/api/observations");
      if (feed.schema !== "qaiz.observations/1") throw new Error("invalid feed");
      if (feed.status !== "ok" || !feed.items.length) return;
      status.textContent = "資料確認 " + feed.reviewedOn;
      section.hidden = false;
      renderObservationTimeline(feed);
      const selected = [...feed.items].sort((a, b) => {
        const when = (row) => row.publishedOn || row.eventEndOn || "";
        return when(b).localeCompare(when(a));
      });
      let topic = "", showAll = false;
      function show() {
        const rows = selected.filter((item) => !topic || item.category === topic);
        box.replaceChildren(...(showAll ? rows : rows.slice(0, 4)).map((item) => el("article", {},
          el("p", { class: "sub" },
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
    } catch { section.hidden = true; }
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
      const table = values.querySelector(".values");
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
      window.matchMedia?.("(prefers-color-scheme: dark)").addEventListener?.("change", draw);
    } catch {
      view.hidden = true;
    }
  }

  /* ---------- 株と経済 ---------- */
  const COMPANY = { AAPL: ["アップル", "Apple"], AMZN: ["アマゾン", "Amazon"], AVGO: ["ブロードコム", "Broadcom"], COST: ["コストコ", "Costco"], GOOGL: ["アルファベット（Google）", "Alphabet (Google)"], JPM: ["JPモルガン", "JPMorgan Chase"], KO: ["コカ・コーラ", "Coca-Cola"], META: ["メタ", "Meta"], MSFT: ["マイクロソフト", "Microsoft"], NFLX: ["ネットフリックス", "Netflix"], NVDA: ["エヌビディア", "NVIDIA"], TSLA: ["テスラ", "Tesla"], V: ["ビザ", "Visa"], WMT: ["ウォルマート", "Walmart"] };
  const COUNTRIES = ["US", "JP", "CN", "DE", "GB", "IN", "KR", "MY"], CURRENCIES = ["USD", "EUR", "GBP", "CHF", "MYR", "JPY"];
  const regions = new Intl.DisplayNames([LOCALE], { type: "region" }), coins = new Intl.DisplayNames([LOCALE], { type: "currency" });
  const company = (c) => COMPANY[c.ticker]?.[LANG === "ja" ? 0 : 1] ?? c.name, country = (code) => regions.of(code), coin = (code) => coins.of(code);
  const fix = (v, d, unit = "") => (Number.isFinite(v) ? v.toLocaleString(LOCALE, { minimumFractionDigits: d, maximumFractionDigits: d }) + unit : t("不明"));
  /** 右から左の言葉の中でも、符号と % の並びを変えない */
  const ltr = (s) => (document.documentElement.dir === "rtl" ? `\u2066${s}\u2069` : s);
  const plus = (v, d, unit = "") => (Number.isFinite(v) ? ltr((v > 0 ? "+" : "") + fix(v, d, unit)) : t("不明"));
  const grow = (now, before) => (Number.isFinite(now) && Number.isFinite(before) && before > 0 ? (now / before - 1) * 100 : null);
  const gap = (now, before) => (Number.isFinite(now) && Number.isFinite(before) ? now - before : null);
  const short = new Intl.NumberFormat(LOCALE, { style: "currency", currency: "USD", currencyDisplay: "narrowSymbol", notation: "compact", maximumFractionDigits: 1 });
  // 縮めた書き方が読みにくい言葉は、10億の単位をそのまま書く
  const BILLION = { hi: (n) => `$${n} अरब`, bn: (n) => `$${n} বিলিয়ন`, ar: (n) => `${n} مليار $` };
  /** 売上や利益。日本語は億ドル、ほかの言語はその言語の縮め方 */
  const money = (v) => (!Number.isFinite(v) ? t("不明") : LANG === "ja" ? fix(v / 1e8, Math.abs(v) >= 1e11 ? 0 : 1, "億ドル") : BILLION[LANG] ? BILLION[LANG](fix(v / 1e9, 1)) : short.format(v));
  const jaDate = (d) => d.split("-").map(Number).join("/");
  const ymd = (d) => (LANG === "ja" ? jaDate(d) : new Date(d + "T00:00:00Z").toLocaleDateString(LOCALE, { dateStyle: "medium", timeZone: "UTC" }));
  const month = (m) => (LANG === "ja" ? `${m.split("-").map(Number).join("年")}月` : new Date(m + "-01T00:00:00Z").toLocaleDateString(LOCALE, { year: "numeric", month: "short", timeZone: "UTC" }));
  globalThis.QAIZ = { locale: LOCALE, t, company, country, money, signed: (v) => plus(v, 1, "%") };
  /** まとめてコピーするときの行。画面に出した数字だけを入れる */
  const copyLines = new Map();

  /* 通貨。ECB が公表するのは 1 ユーロあたりの値だけなので、日付がそろうものどうしを割る */
  function renderCoins(d) {
    const box = $("#coin-list"), choose = $("#coin-base");
    if (!box) return;
    const rate = (c) => (c === "EUR" ? { value: 1, change: 0, on: null } : d.rates[c]);
    const cross = (from, to) => {
      const a = rate(from), b = rate(to);
      if (!a || !b || (a.on && b.on && a.on !== b.on)) return null;
      return { value: b.value / a.value, change: Number.isFinite(a.change) && Number.isFinite(b.change) ? ((1 + b.change / 100) / (1 + a.change / 100) - 1) * 100 : null };
    };
    const show = (base) => {
      const rows = CURRENCIES.filter((c) => c !== base).map((c) => ({ c, unit: c === "JPY" ? 100 : 1, r: cross(c, base) })).filter((x) => x.r);
      const widest = Math.max(0.05, ...rows.map((x) => Math.abs(x.r.change ?? 0)));
      box.replaceChildren(...rows.map(({ c, unit, r }) => {
        const v = r.value * unit, bar = el("i", { class: r.change < 0 ? "down" : "up" });
        bar.style.width = `${Math.abs(r.change ?? 0) / widest * 50}%`;
        return el("li", {},
          el("span", { class: "code num" }, c), el("span", { class: "coin" }, coin(c), el("small", {}, `${unit} ${c}`)),
          el("span", { class: "rate" }, el("b", { class: "num" }, fix(v, v >= 20 ? 2 : 4)), el("small", {}, coin(base))),
          el("span", { class: "move" }, el("span", { class: "track" }, bar), el("span", {}, plus(r.change, 2, "%"))));
      }));
      for (const b of choose.children) b.setAttribute("aria-pressed", String(b.dataset.coin === base));
      const on = Object.values(d.rates)[0]?.on ?? d.on;
      $("#coin-note").replaceChildren(t("{0}の、ユーロあたりの公表値から計算した参考値。棒は前の公表からの動き。取引の値段ではありません。元の値は", ymd(on)), " ",
        safeLink("https://www.ecb.europa.eu/stats/policy_and_exchange_rates/euro_reference_exchange_rates/html/index.en.html", t("ECBのサイト")), t("で無料で見られます。Source: ECB statistics."));
      copyLines.set("euro", rows.map(({ c, unit, r }) => `${unit} ${c} = ${fix(r.value * unit, r.value * unit >= 20 ? 2 : 4)} ${base} (${on}, ECB)`));
    };
    choose.replaceChildren(...["JPY", "USD", "EUR", "GBP", "CHF", "MYR"].filter((c) => rate(c)).map((c) => {
      const b = el("button", { type: "button", "data-coin": c, "aria-label": coin(c) }, c);
      b.addEventListener("click", () => show(c));
      return b;
    }));
    show(LANG === "ja" ? "JPY" : ["es", "fr", "pt"].includes(LANG) ? "EUR" : "USD");
  }

  const ECONOMY = {
    "us-rates": {
      path: "/api/economy/us-rates", keys: ["ten"],
      show(d, now) {
        const ten = d.yields.find((y) => y.tenor === "10年"), name = { "3か月": t("3か月"), "2年": t("2年"), "5年": t("5年"), "10年": t("10年"), "30年": t("30年") };
        now("ten", fix(ten.value, 2, "%"), t("前の日から {0}。{1}", plus(gap(ten.value, ten.previous), 2), ymd(d.on)));
        $("#rates-more div").replaceChildren(
          stack([t("期間"), t("利回り"), t("前の日から")], d.yields.map((y) => [name[y.tenor] ?? y.tenor, fix(y.value, 2, "%"), plus(gap(y.value, y.previous), 2)])),
          el("p", { class: "sub" }, t("{0}の米国債。差は計算。出典", ymd(d.on)), " ", safeLink("https://www.federalreserve.gov/releases/h15/", "FRB H.15")));
        return d.yields.map((y) => `${t("米国債")} ${name[y.tenor] ?? y.tenor} ${fix(y.value, 2, "%")} (${d.on})`);
      },
    },
    "us-labor": {
      path: "/api/economy/us-labor", keys: ["cpi", "jobless"],
      show(d, now, part) {
        const year = (m) => plus(grow(m?.value, m?.yearAgo), 1, "%"), when = (m) => (!m ? t("不明") : m.preliminary ? t("{0}・速報", month(m.month)) : month(m.month));
        now("cpi", year(d.cpi), when(d.cpi));
        now("jobless", fix(d.unemployment?.value, 1, "%"), t("前の月は {0}。{1}", fix(d.unemployment?.previous, 1, "%"), when(d.unemployment)));
        const jobs = gap(d.payrolls?.value, d.payrolls?.previous), people = jobs === null ? t("不明") : LANG === "ja" ? plus(jobs / 10, 1, "万人") : plus(jobs * 1000, 0);
        const rows = [[t("物価（全体）"), t("1年前から {0}", year(d.cpi)), when(d.cpi)], [t("物価（食品とエネルギーを除く）"), t("1年前から {0}", year(d.core)), when(d.core)],
          [t("失業率"), fix(d.unemployment?.value, 1, "%"), when(d.unemployment)], [t("働いている人の数"), t("前の月から {0}", people), when(d.payrolls)],
          [t("平均時給"), t("1年前から {0}", year(d.wage)), when(d.wage)]];
        $("#labor-more div").replaceChildren(stack([t("項目"), t("数字"), t("いつ")], rows),
          el("p", { class: "sub" }, t("伸び率と増減は計算。{0} 取得。出典", ymd(part.retrievedAt.slice(0, 10))), " ", safeLink("https://www.bls.gov/cpi/", "BLS CPI"), " / ", safeLink("https://www.bls.gov/ces/", "BLS CES"), ". BLS.gov cannot vouch for the data or analyses derived from these data after the data have been retrieved from BLS.gov."));
        return rows.map((r) => r.join(" / "));
      },
    },
    euro: {
      path: "/api/economy/euro", keys: ["yen"],
      show(d, now) {
        const usd = d.rates.USD, jpy = d.rates.JPY, same = usd && jpy && usd.on === jpy.on, v = same ? jpy.value / usd.value : null;
        const move = same && Number.isFinite(usd.change) && Number.isFinite(jpy.change) ? ((1 + jpy.change / 100) / (1 + usd.change / 100) - 1) * 100 : null;
        now("yen", LANG === "ja" ? fix(v, 1, "円") : fix(v, 1), same ? t("前の公表から {0}。{1}", plus(move, 2, "%"), ymd(jpy.on)) : t("不明"));
        renderCoins(d);
        return copyLines.get("euro") ?? [];
      },
    },
    companies: {
      path: "/api/economy/companies", box: "#company-list",
      show(list) {
        $("#company-list").replaceChildren(...list.map((c) => {
          const p = c.quarter ?? c.annual, g = grow(p?.revenue, p?.revenueBefore), i = grow(p?.income, p?.incomeBefore);
          return el("details", {},
            el("summary", {}, el("span", { class: "who" }, company(c), el("small", {}, c.ticker)),
              el("span", { class: "sales" }, money(p?.revenue), el("small", {}, p ? `${c.quarter ? t("3か月分") : t("1年分")} ${g === null ? t("比較なし") : plus(g, 1, "%")}` : ""))),
            p ? el("dl", {},
              el("dt", {}, t("期間")), el("dd", {}, `${ymd(p.start)} – ${ymd(p.end)}`),
              el("dt", {}, p.incomeAll ? t("純利益（非支配持分を含む）") : t("純利益")), el("dd", {}, money(p.income) + (i === null ? "" : ` (${plus(i, 1, "%")})`)),
              p.eps === null ? null : [el("dt", {}, t("1株あたり利益")), el("dd", {}, LANG === "ja" ? fix(p.eps, 2, "ドル") : "$" + fix(p.eps, 2))],
              el("dt", {}, t("届出")), el("dd", {}, safeLink(c.url, `${p.form} (${ymd(p.filed)})`))) : el("p", { class: "sub" }, t("新しい決算の数字を取れていません。")));
        }));
        return list.flatMap((c) => { const p = c.quarter ?? c.annual; return p ? `${company(c)}: ${t("売上")} ${money(p.revenue)} / ${t("純利益")} ${money(p.income)} (${p.start} – ${p.end})` : []; });
      },
      credit: (part) => [t("伸び率は計算。{0} 更新。株価は載せていません。出典", ymd(part.retrievedAt.slice(0, 10))), " ", safeLink("https://www.sec.gov/edgar/search/", "SEC EDGAR")],
    },
    world: {
      path: "/api/economy/world", box: "#country-list",
      show(d) {
        const cell = (v) => (v ? `${fix(v.value, 1, "%")} (${v.year})` : t("不明"));
        const rows = COUNTRIES.filter((c) => d[c]).map((c) => [country(c), cell(d[c].growth), cell(d[c].inflation), cell(d[c].unemployment)]);
        const names = [t("国"), t("経済の成長"), t("物価の上昇"), t("失業率")];
        $("#country-list").replaceChildren(stack(names, rows, [], "three"));
        return rows.map((r) => `${r[0]}: ${names.slice(1).map((n, i) => `${n} ${r[i + 1]}`).join(" / ")}`);
      },
      credit: () => [t("小数第1位に丸めています。出典"), " ", safeLink("https://data.worldbank.org/", "The World Bank: World Development Indicators"), " (CC BY 4.0)"],
    },
  };

  /** 紹介ページの例に出す数字を、いまの値に差し替える。取れなければ、日付つきで書いてある値のまま */
  async function renderLive() {
    const put = (name, text) => { for (const n of document.querySelectorAll(`[data-live="${name}"]`)) n.textContent = text; };
    if (!$("[data-live]")) return;
    getJson("/api/economy/us-rates").then(({ data }) => {
      const ten = data.yields.find((y) => y.tenor === "10年").value;
      if (!Number.isFinite(ten)) return;
      put("ten", fix(ten, 2, "%"));
      put("ten-note", t("10年国債、{0}。FRB H.15から。", ymd(data.on)));
    }).catch(() => {});
    getJson("/api/economy/companies").then(({ data }) => {
      const p = data.find((x) => x.ticker === "NVDA")?.quarter;
      if (!Number.isFinite(p?.revenue)) return;
      put("nvda", money(p.revenue));
      put("nvda-note", t("{0}までの3か月の売上。1年前から {1}。会社がSECに出した書類から。", ymd(p.end), plus(grow(p.revenue, p.revenueBefore), 1, "%")));
    }).catch(() => {});
  }

  async function renderEconomy() {
    if (!$("#now")) return;
    const now = (key, value, note) => { $(`[data-now="${key}"]`).textContent = value; $(`[data-now="${key}-note"]`).textContent = note; };
    await Promise.all(Object.entries(ECONOMY).map(async ([id, view]) => {
      try {
        const part = await getJson(view.path);
        copyLines.set(id, view.show(part.data, now, part));
        if (view.credit) $(`[data-credit="${id}"]`).replaceChildren(...view.credit(part));
      } catch (err) {
        for (const key of view.keys ?? []) now(key, "–", t("いま読み込めません"));
        if (view.box) fail($(view.box), err);
      }
    }));
  }

  function renderMarketContext(context) {
    const status = $("#market-observation-status");
    const list = $("#market-observation-list");
    if (!status || !list) return;
    if (context?.status !== "current" || !context.items.length) return;
    $("#market-observations").hidden = false;
    const recent = context.items.filter((item) => item.state === "reported");
    const calendar = context.items.filter((item) => item.state !== "reported");
    status.textContent = "公表済み " + recent.length + "件 · 日程 " + calendar.length + "件 · 資料確認 " + context.reviewed_at.slice(0, 10);
    const groups = [
      ["公表済み", [...recent].sort((a, b) => b.date.localeCompare(a.date)), true],
      ["公表日程", [...calendar].sort((a, b) => a.date.localeCompare(b.date)), false],
    ];
    list.replaceChildren(...groups.map(([label, items, open]) =>
      el("details", { class: "market-observation-group", open: open ? "" : null }, el("summary", {}, label + " " + items.length + "件"),
        items.map((item) => el("article", {},
          el("p", { class: "sub" }, [item.region, item.topic, item.date,
            item.state === "pending-confirmation" ? "結果未確認" : ""].filter(Boolean).join(" · ")),
          el("h3", {}, item.title), el("p", {}, item.fact),
          el("p", { class: "small" }, el("strong", {}, "次に見る点"), " " + item.nextCheck),
          safeLink(item.url, item.publisher + "の原典")))),
    ));
  }

  function formatMarketBriefing() {
    const blocks = ["us-rates", "us-labor", "euro", "companies", "world"].map((id) => copyLines.get(id)).filter((lines) => lines?.length);
    return [t("QAIZ｜株と経済のいま"), ...blocks.map((lines) => lines.join("\n")), t("出典: FRB H.15、BLS、ECB statistics、SEC EDGAR、The World Bank (CC BY 4.0)。計算を含む。投資助言ではありません。") + "\n" + location.origin + "/"].join("\n\n");
  }

  function prepareMarketCopy() {
    const button = $("#market-copy");
    if (!button) return;
    const status = $("#market-copy-status");
    const dialog = $("#market-copy-dialog");
    const textarea = $("#market-copy-text");

    button.addEventListener("click", async () => {
      const text = formatMarketBriefing();
      try {
        await navigator.clipboard.writeText(text);
        status.textContent = t("コピーしました。");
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
      const day = el("p", { class: "small" }, `対象日 ${r.date} (UTC)`);
      if (r.abstained || !r.items?.length) return;
      $("#one-question").hidden = false;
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
    } catch { /* 出せるものが無い日は、欄ごと出さない */ }
  }

  renderNext();
  renderObservations();
  renderEconomy();
  renderLive();
  if ($("#reference-history-view")) renderReferenceHistory(getJson("/api/compliance"));
  prepareMarketCopy();
  renderQuestion();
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
          for (const topic of data.categories) {
            category.append(el("option", { value: topic.id }, `${topic.label}（${topic.count}）`));
          }
        }
        current = data.offset;
        nextOffset = data.nextOffset;
        previous.disabled = current === 0;
        next.disabled = nextOffset === null;
        status.textContent = data.items.length
          ? `${data.total}件中 ${current + 1}〜${current + data.items.length}件 · 確認 ${data.reviewedOn}`
          : "該当する資料がありません。";
        const names = new Map(data.categories.map((topic) => [topic.id, topic.label]));
        result.replaceChildren(...data.items.map((entry) => el("article", {},
          el("p", { class: "sub" }, `${names.get(entry.category)} · ${entry.region}`),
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

  /* ---------- つなぐ: 損を戻すのに要る上昇 ---------- */
  $("#loss")?.addEventListener("input", (event) => {
    const lost = Number(event.target.value);
    $("#lv").textContent = lost;
    $("#out").textContent = `+${((1 / (1 - lost / 100) - 1) * 100).toLocaleString("en-US", { maximumFractionDigits: 2 })}%`;
  });
})();
