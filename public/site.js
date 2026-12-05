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
  async function renderStatus() {
    const box = $("#status");
    if (!box) return;
    try {
      const r = await getJson("/api/compliance");
      const open = r.summary?.surfacesOpen ?? [];
      const own = ["/api/observations", "/api/sources", "/api/health", "/api/compliance", "/api/almanac", "/api/calendar", "/api/1q/today", "/api/1q/questions"];
      const market = open.filter((p) => !own.includes(p));
      box.replaceChildren(el("p", {}, market.length
        ? `許諾を確認したデータによる公開面: ${market.join(", ")}`
        : "市場データ・ニュース・SNS・現実世界の観測は、すべて停止中です (許諾を確認したデータ源: 0 件)。"));
    } catch (e) { fail(box, e); }
  }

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

  async function renderCoverageChart() {
    const chart = $("#coverage-chart");
    if (!chart) return;
    try {
      const data = await getJson("/api/sources?limit=1");
      if (data.mode !== "primary-links") throw new Error("invalid directory");
      const scale = Math.max(1, ...data.categories.map((category) => category.count));
      $("#dashboard-source-count").textContent = data.total;
      chart.replaceChildren(el("ul", { class: "dash-chart" }, data.categories.map((category) => el("li", {},
        el("span", {}, category.label),
        el("meter", { "aria-label": category.label + "の資料数", min: 0, max: scale, value: category.count }),
        el("strong", {}, category.count),
      ))));
    } catch {
      chart.replaceChildren(el("p", { class: "muted" }, "資料の件数を確認できません。"));
    }
  }

  async function renderObservations() {
    const box = $("#observation-list");
    if (!box) return;
    const status = $("#observation-status");
    const categories = { economy: "政策・経済", technology: "技術", science: "科学", trade: "貿易・物流", energy: "エネルギー・資源" };
    const labels = { scheduled: "予定", published: "公表済み", "pending-confirmation": "結果未確認" };
    try {
      const feed = await getJson("/api/observations");
      if (feed.schema !== "qaiz.observations/1") throw new Error("invalid feed");
      if (feed.status === "stale") {
        status.textContent = `確認期限切れ · 最終確認 ${feed.reviewedOn}`;
        return;
      }
      if (feed.status !== "ok") throw new Error("feed unavailable");
      status.textContent = `資料確認 ${feed.reviewedOn} · 期限 ${feed.expiresOn}`;
      $("#dashboard-observation-count").textContent = feed.items.length;
      box.replaceChildren(...feed.items.map((item) => el("article", { class: "observation-row" },
        el("p", { class: "small muted" }, `${categories[item.category]} · ${labels[item.state]}`),
        el("h3", {}, item.title),
        el("p", {}, item.summary),
        el("details", {}, el("summary", {}, "次に確認する点"), el("p", {}, item.nextCheck)),
        safeLink(item.url, item.publisher + "の原典"),
      )));
    } catch {
      status.textContent = "Undercurrentの観測を取得できません。時間をおいて再読み込みしてください。";
    }
  }

  async function renderReferenceRates() {
    const box = $("#reference-rate-table");
    if (!box) return;
    try {
      const rights = await getJson("/api/compliance");
      const report = rights.surfaces?.find((surface) => surface.path === "/api/reference-rates");
      if (report?.open !== true) {
        box.replaceChildren(el("p", { class: "muted" },
          "QAIZ内での表示は利用条件と公開の審査待ちです。ECBの原典で公表値をご覧ください。"));
        return;
      }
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
      box.replaceChildren(el("p", { class: "muted" }, "参考値の取得状況を確認できません。ECBの原典でご確認ください。"));
    }
  }

  async function renderQuestion() {
    const box = $("#question");
    if (!box) return;
    try {
      const r = await getJson("/api/1q/today");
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
    } catch (e) { fail(box, e); }
  }

  prepareTheme();
  renderCoverageChart();
  renderObservations();
  renderReferenceRates();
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
        form.hidden = false;
        current = data.offset;
        nextOffset = data.nextOffset;
        previous.disabled = current === 0;
        next.disabled = nextOffset === null;
        status.textContent = data.items.length
          ? `${data.total}件中 ${current + 1}〜${current + data.items.length}件 · 確認 ${data.reviewedOn}`
          : "該当する資料がありません。";
        const names = new Map(data.categories.map((topic) => [topic.id, topic.label]));
        result.replaceChildren(...data.items.map((entry) => el("article", { class: "card" },
          el("p", { class: "small muted" }, `${names.get(entry.category)} · ${entry.region}`),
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
  renderStatus();
  renderAlmanac();
  renderCalendar();
  renderRights();
})();
