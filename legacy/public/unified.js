"use strict";
/*
 * Unified observation view. Isolated from QAIZ's factor/outlook logic.
 * Accessible only as a reader of GET /api/unified; never posts model inputs.
 * All remote titles and URLs are treated as untrusted data.
 */
const UNIFIED_UI = { loading: false, lastLoadedAt: 0, error: null, category: "all" };

function unifiedSafeUrl(raw) {
  try {
    const u = new URL(raw);
    return u.protocol === "https:" && !u.username && !u.password ? u.href : "";
  } catch { return ""; }
}
function unifiedStatus(state) {
  const status = state?.status || "unavailable";
  const labels = { ok: "接続中", stale: "鮮度注意", unavailable: "未接続", invalid: "形式不正" };
  return '<span class="u-status ' + (status === "ok" ? "good" : status === "stale" ? "warn" : "bad") + '">' +
    esc(labels[status] || "不明") + '</span>';
}
function unifiedSource(name, value) {
  const age = typeof value?.ageHours === "number" ? value.ageHours.toFixed(1) + "時間前" : "不明";
  const whenText = value?.generatedAt ? when(value.generatedAt) : "データなし";
  const note = value?.note || "";
  let coverage = "";
  if (name === "市場" && value?.covered !== null && value?.universeSize !== null) {
    coverage = "対象 " + esc(value.covered) + "/" + esc(value.universeSize);
  }
  if (name === "世界" && value?.coverage?.up != null) {
    coverage = "収集元 " + esc(value.coverage.up) + "/" + esc(value.coverage.total);
  }
  return '<div class="u-source"><div class="u-source-top"><b>' + esc(name) + '</b>' +
    unifiedStatus(value) + '</div><div class="u-source-date">観測 ' + esc(whenText) +
    ' · 更新から ' + esc(age) + '</div>' +
    (coverage ? '<div class="u-source-date">' + coverage + '</div>' : '') +
    '<div class="u-source-note">' + esc(note) + '</div></div>';
}
async function loadUnified(force = false) {
  if (UNIFIED_UI.loading) return;
  if (!force && S.unified && Date.now() - UNIFIED_UI.lastLoadedAt < 180000) return;
  UNIFIED_UI.loading = true;
  UNIFIED_UI.error = null;
  try {
    const data = await api("/api/unified");
    if (data.schema !== "qaiz.unified-observation/1") throw new Error("統合APIの形式が一致しません");
    S.unified = data;
    UNIFIED_UI.lastLoadedAt = Date.now();
  } catch (e) {
    UNIFIED_UI.error = e instanceof Error ? e.message : String(e);
    S.unified = null;
  } finally {
    UNIFIED_UI.loading = false;
    if (S.tab === "unified") render();
  }
}
function unifiedEvidence(e) {
  const links = (e.evidence || []).map((ev) => {
    const url = unifiedSafeUrl(ev.url);
    if (!url) return "";
    return '<a class="u-link" href="' + esc(url) +
      '" target="_blank" rel="noopener noreferrer nofollow" title="' +
      esc(ev.title || "") + '">' + esc(ev.source || "出典") + '</a>';
  }).filter(Boolean).join(" ");
  return links || '<span class="muted">出典リンクなし</span>';
}
function unifiedTrends(data) {
  const trends = Array.isArray(data?.world?.trends) ? data.world.trends.slice(0, 24) : [];
  const rows = trends.map((t, i) => {
    const sc = typeof t.trendScore === "number" ? Math.max(0, Math.min(100, t.trendScore)) : 0;
    const vel = typeof t.velocity === "number" ? (t.velocity > 0 ? "+" : "") + t.velocity.toFixed(2) : "不明";
    return '<div class="u-trend"><span class="u-trend-rank">' + (i + 1) +
      '</span><div class="u-trend-main"><b>' + esc(t.term) +
      '</b><div class="u-date">' + esc(t.category || "other") +
      ' · ' + esc(t.sourceCount) + '媒体 · EMA差 ' + esc(vel) +
      ' · ' + esc(t.status) + '</div><div class="u-trend-track"><span style="width:' +
      sc + '%"></span></div></div><b class="u-trend-score">' +
      esc(t.trendScore ?? "—") + '</b></div>';
  }).join("");
  return '<div class="panel"><h3>急上昇トレンド <span class="hint">UNDERCURRENT · 各回の相対熱量ランキング</span></h3>' +
    '<div class="pad">' + (rows || '<div class="u-empty">トレンドは未取得です。データの鮮度と接続状態を確認してください。</div>') +
    '<div class="u-note">最高値を100とした当該観測回内の相対値。世界ニュースの編集優先度とも、QAIZの株式スコアとも比較できません。</div></div></div>';
}
function unifiedWorld(data) {
  const events = Array.isArray(data?.world?.events) ? data.world.events : [];
  const categories = [...new Map(events.map((x) => [x.category, x.categoryLabel || x.category])).entries()];
  const options = [['all', 'すべて'], ...categories].map(([id, name]) =>
    '<option value="' + esc(id) + '" ' + (UNIFIED_UI.category === id ? "selected" : "") + '>' +
    esc(name) + '</option>').join("");
  const shown = UNIFIED_UI.category === "all" ? events : events.filter((x) => x.category === UNIFIED_UI.category);
  const cards = shown.map((e) => {
    const impact = typeof e.impact === "number" ? '編集優先度 ' + Math.round(e.impact) + '/100' : '優先度不明';
    return '<article class="u-event"><div class="u-event-meta"><span>' +
      esc(e.categoryLabel || e.category) + '</span><span>' + esc(impact) +
      '</span><span class="u-unverified">真偽未検証</span></div><h4>' +
      esc(e.title) + '</h4><p class="u-date">話題時刻 ' + esc(when(e.eventAt)) +
      ' · 検出 ' + esc(when(e.availableAt)) + ' · 言及 ' +
      esc(e.sourceCount) + '媒体 / ' + esc(e.publisherCount) +
      'ドメイン</p><div class="u-evidence">' + unifiedEvidence(e) +
      '</div><div class="u-note">' + esc(e.caution || "一次情報で確認が必要です") +
      '</div></article>';
  }).join("");
  return '<div class="panel"><h3>世界の動き <span class="hint">UNDERCURRENT · 語られていることと、確認できた事実は別</span></h3>' +
    '<div class="pad"><div class="u-filter"><label for="unified-category">分野で絞る</label>' +
    '<select id="unified-category">' + options + '</select><span class="muted small">' +
    shown.length + '件表示</span></div>' +
    (!shown.length ? '<div class="u-empty">この条件の話題はまだ取得できていません。ソースの状態を確認してください。</div>' : cards) +
    '</div></div>';
}
function unifiedMarket(data) {
  const r = data?.market?.regime;
  if (!r) return '<div class="panel"><h3>市場の地形</h3><div class="pad muted">QAIZ市場データはまだ利用できません。</div></div>';
  const trends = { bull: "上昇基調", bear: "下降基調", range: "レンジ" };
  const vols = { low: "低ボラ", normal: "平常", elevated: "高め", stress: "ストレス" };
  const risk = { "risk-on": "リスクオン", neutral: "中立", "risk-off": "リスクオフ" };
  const values = [
    ["トレンド", trends[r.trend] || r.trend || "不明"],
    ["変動率", vols[r.volatility] || r.volatility || "不明"],
    ["リスク選好", risk[r.riskAppetite] || r.riskAppetite || "不明"],
    ["基準日", r.asOf || "不明"],
  ];
  const detail = Array.isArray(r.evidence) ? r.evidence.slice(0, 5).map((x) =>
    '<li>' + esc(x.name) + '：' + esc(x.reading || x.value) + '</li>').join("") : "";
  return '<div class="panel"><h3>市場の地形 <span class="hint">QAIZ · 既存の独立した市場分析</span></h3>' +
    '<div class="pad"><div class="u-tiles">' + values.map(([k, v]) => '<div><div class="muted small">' +
    esc(k) + '</div><b>' + esc(v) + '</b></div>').join("") + '</div>' +
    (detail ? '<ul class="u-details">' + detail + '</ul>' : "") +
    '<div class="u-note">これは現在の市場の状態で、UNDERCURRENTの話題や物理観測から価格の方向を予測した結果ではありません。</div></div></div>';
}
function unifiedPhysical(data) {
  const p = data?.physical;
  if (!p) return '<div class="panel"><h3>現実世界の観測</h3><div class="pad muted">物理観測は未収集または現在利用できません。</div></div>';
  const items = Array.isArray(p.notable) ? p.notable : [];
  const events = Array.isArray(p.events) ? p.events : [];
  const notable = items.map((x) => {
    const h = x.historical;
    const ratio = typeof h?.ratio === "number" ? (h.ratio * 100).toFixed(1) + "%" : "基準不足";
    const reliability = x.anomaly?.reliability;
    return '<div class="u-physical"><b>' + esc(x.title) + '</b><span class="u-bubble">' +
      esc(x.domain) + '</span><div class="u-date">季節別基準との乖離 ' +
      esc(ratio) + ' · 有効観測 ' + esc(reliability?.validDays7 ?? "不明") +
      '/7日 · 遅延 ' + esc(reliability?.lagDays ?? "不明") +
      '日</div><div class="u-note">市場との因果関係：未検証。過去の水準変化や欠測の影響を別途確認。</div></div>';
  }).join("");
  const recent = events.slice(0, 6).map((e) => {
    const link = unifiedSafeUrl(e.url);
    const title = link ? '<a href="' + esc(link) +
      '" target="_blank" rel="noopener noreferrer nofollow">' + esc(e.title) + '</a>' : esc(e.title);
    return '<div class="u-date">' + esc(when(e.time)) + ' · ' + title + '</div>';
  }).join("");
  return '<div class="panel"><h3>現実世界の観測 <span class="hint">海運・日射・災害など</span></h3>' +
    '<div class="pad">' + (notable || '<div class="u-empty">顕著な乖離は記録されていません。これは正常を保証しません。</div>') +
    (recent ? '<div class="u-minihead">観測イベント</div>' + recent : '') +
    '<div class="u-note">欠測は0ではありません。観測基準との乖離と、経済的な重要度は異なる概念です。</div></div></div>';
}
function unifiedFrontier(data) {
  const feeds = Array.isArray(data?.frontier) ? data.frontier : [];
  if (!feeds.length) return "";
  const cols = feeds.map((f) => {
    const items = Array.isArray(f.items) ? f.items : [];
    const site = unifiedSafeUrl(f.site);
    const rows = items.slice(0, 8).map((x) => {
      const url = unifiedSafeUrl(x.url);
      const title = url ? '<a href="' + esc(url) + '" target="_blank" rel="noopener noreferrer nofollow">' +
        esc(x.title) + '</a>' : esc(x.title);
      const topics = (x.topics || []).slice(0, 3).map((t) => '<span class="u-bubble">' + esc(t) + '</span>').join(" ");
      return '<article class="u-event"><h4>' + title + '</h4><p class="u-date">' +
        esc((x.sources || []).join(" / ") || "出典不明") + ' · 公開 ' + esc(when(x.date)) +
        ' · 初出 ' + esc(when(x.firstSeenAt)) + '</p>' + (topics ? '<div>' + topics + '</div>' : '') +
        (x.summary ? '<div class="u-note">' + esc(x.summary) + '</div>' : '') + '</article>';
    }).join("");
    const head = '<div class="u-minihead">' + esc(f.label) + ' · ' +
      (site ? '<a class="u-link" href="' + esc(site) + '" target="_blank" rel="noopener noreferrer">' + esc(f.repo) + '</a>' : esc(f.repo)) +
      ' ' + unifiedStatus(f) + '</div>';
    return '<div>' + head + (rows || '<div class="u-empty">まだ取得できていません。接続状態を確認してください。</div>') + '</div>';
  }).join("");
  return '<div class="panel"><h3>研究フロンティア <span class="hint">Mathematical-Physics-Lab- · Orbital Eternity のレーダー</span></h3>' +
    '<div class="pad"><div class="u-frontier">' + cols + '</div>' +
    '<div class="u-note">論文・報道の見出しの写しです (ハッシュ検証済みのものだけ表示)。研究の正しさも、株価との関係も判定していません。株式スコア・見通しには入れていません。</div></div></div>';
}
function viewUnified() {
  if (!S.unified && !UNIFIED_UI.loading && !UNIFIED_UI.error) {
    void loadUnified();
  }
  const d = S.unified;
  const status = d ? '<div class="u-statusgrid">' +
    unifiedSource("市場", d.sources?.qaiz) +
    unifiedSource("世界", d.sources?.undercurrent) +
    unifiedSource("物理", d.sources?.physical) +
    (d.sources?.mpl ? unifiedSource("数理物理", d.sources.mpl) : "") +
    (d.sources?.orbital ? unifiedSource("ディープテック", d.sources.orbital) : "") + '</div>' : "";
  const heading = '<div class="u-head"><div><div class="sec-title">世界 × 市場 × 現実世界</div>' +
    '<p class="muted">UNDERCURRENTとQAIZの観測を同じ時間軸で確認する。異なるスコアを合算しない。</p><p><a href="/worldfield.html">World Field：世界状態の観測・研究</a></p></div>' +
    '<button type="button" class="act" id="unified-retry" ' +
    (UNIFIED_UI.loading ? 'disabled' : '') + '>接続・データを再確認</button></div>';
  if (UNIFIED_UI.error) return heading + '<div class="panel"><div class="pad err">' +
    esc(UNIFIED_UI.error) + '</div></div>';
  if (!d) return heading + '<div class="loading">統合観測を読み込んでいます…</div>';
  return heading + status +
    '<div class="u-disclaimer">時刻は各データ源ごとに異なります。市場の総合スコアと世界の編集優先度は比較できません。世界の話題は真偽未検証です。</div>' +
    '<div class="grid cols-main-side-narrow"><div>' + unifiedTrends(d) + '<div class="gap"></div>' + unifiedWorld(d) +
    '</div><div>' + unifiedMarket(d) + '<div class="gap"></div>' + unifiedPhysical(d) +
    '</div></div><div class="gap"></div>' + unifiedFrontier(d) +
    '<div class="u-foot">統合は読み取り専用。株式ランキング、13の市場評価要素、予測検証には世界潮流・物理観測・研究フロンティアを混入させていません。</div>';
}
