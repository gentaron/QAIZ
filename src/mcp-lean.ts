/**
 * MCP の短い形・深掘り・効率の指標。
 *
 * CELINT (非公開の先行実験) で効いた作りを、QAIZ の規律の内側に移したもの。違いは次の 2 つ。
 * - 外へ検索しに行かない。読むのは、権利台帳が MCP での配布を許した公開面だけ (allow を必ず通す)
 * - つながりは「同じ語が出た」という事実だけ。因果・予測・売買の示唆を作らない
 *
 * 短い形は項目を減らすだけで、値を作り直さない。想定と違う形が来たら、削らずそのまま返す。
 */

import type { Allow, ApiGet } from "./mcp.ts";

type Row = Record<string, any>;

const clip = (v: unknown, n: number): string => {
  const s = String(v ?? "").replace(/\s+/g, " ").trim();
  return s.length > n ? `${s.slice(0, n - 1)}…` : s;
};
const line = (...xs: unknown[]) => xs.filter((x) => x !== null && x !== undefined && x !== "").join(" | ");
const minute = (iso: unknown) => String(iso ?? "").slice(0, 16).replace("T", " ");

/* ---------- 量の見積もり ---------- */

/** おおよそのトークン数。CELINT の mcp/lib/lean.mjs と同じ式 (並べて比べるため、片方だけ変えない) */
export function estimateTokens(text: string): number {
  const cjk = (text.match(/[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}ー]/gu) ?? []).length;
  const words = (text.match(/[A-Za-z0-9]+/g) ?? []).reduce((n, w) => n + Math.ceil(w.length / (w.length > 20 ? 1.6 : 5)), 0);
  const marks = (text.match(/[^\sA-Za-z0-9\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}ー]+/gu) ?? []).length;
  return Math.round(cjk * 0.8 + words + marks);
}

/* ---------- 短い形 ---------- */

const schedule = (r: Row) => line(`${r.date} ${r.time ?? "時刻未定"}`, r.region, `${r.focus ? "★" : ""}${r.title}`,
  Array.isArray(r.watch) && r.watch.length ? `見る所: ${r.watch.join("・")}` : "", r.sourceUrl);

function calendar(v: Row): string {
  return [
    `予定 ${v.window.from}〜${v.window.until}・時刻は日本時間・★は注目${v.coverage?.incomplete || v.coverage?.needsReview ? "・転記の見直しが必要" : ""}。変更されうるので各行の公式リンクで確かめる`,
    ...v.schedule.map(schedule),
    `空 (UTC): ${v.sky.map((s: Row) => `${minute(s.at)} ${s.title}`).join("、") || "なし"}`,
  ].join("\n");
}

function almanac(v: Row): string {
  const { sky, calendars: c, symbols: s } = v;
  return [
    `暦 ${v.date} (${v.timezone})。天文は計算値、暦注と占術は文化的な象徴で、事実でも予測でもない`,
    `月: ${sky.moon.phaseName}・月齢 ${Number(sky.moon.ageDays).toFixed(1)}・${sky.moon.sign} / 太陽: ${sky.sun.sign} / 節気: ${sky.solarTerm.current.name} → ${sky.solarTerm.next.name} ${minute(sky.solarTerm.next.at)} UTC`,
    `逆行中: ${sky.planets.filter((p: Row) => p.retrograde).map((p: Row) => p.nameJa).join("、") || "なし"}`,
    `旧暦 ${c.lunisolar.leap ? "閏" : ""}${c.lunisolar.month}月${c.lunisolar.day}日・${c.lunisolar.rokuyo}・日 ${c.dayKanshi.name}・年 ${c.yearKanshi.name}`,
    `象徴: ${s.tarot.name}${s.tarot.reversed ? " (逆位置)" : ""}・${s.iching.name}`,
    `この先 (UTC): ${v.events.map((e: Row) => `${minute(e.at)} ${e.title}`).join("、")}`,
    ...v.hypotheses.map((h: Row) => `仮説: ${h.claim} — ${h.status}`),
  ].join("\n");
}

function rights(v: Row): string {
  const names = (status: string) => v.sources.filter((s: Row) => s.licenseStatus === status).map((s: Row) => s.name).join("、") || "なし";
  const open = v.surfaces.filter((s: Row) => s.open);
  return [
    `権利台帳 ${v.registryUpdatedAt}・既定は拒否 (${v.policy})・投資助言ではない・法的な証明でもない`,
    `公開中 ${open.length}/${v.surfaces.length}: ${open.map((s: Row) => `${s.label} ${s.path}`).join("、")}`,
    `停止中: ${v.surfaces.filter((s: Row) => !s.open).map((s: Row) => s.label).join("、") || "なし"}`,
    `許諾を確認済みの出所: ${names("cleared")}`,
    `未確認: ${names("unverified")}`,
    `不可: ${names("blocked")}`,
    "面ごとの理由は detail=true",
  ].join("\n");
}

const source = (s: Row) => line(`source:${s.id}`, s.publisher, s.region, s.coverage, s.url);

function sources(v: Row): string {
  return [
    `一次資料の案内 ${v.total} 件中 ${v.items.length} 件 (確認 ${v.reviewedOn})${v.nextOffset === null ? "" : `・続きは offset=${v.nextOffset}`}。本文や相場は取得していない`,
    ...v.items.map(source),
    ...(v.offset ? [] : [`category: ${v.categories.map((c: Row) => `${c.id} ${c.label} ${c.count}`).join("、")}`]),
  ].join("\n");
}

function observations(v: Row): string {
  if (v.status !== "ok") return `公開観測は期限切れ (確認 ${v.reviewedOn}・期限 ${v.expiresOn})。項目は出さない。0 件という意味ではない`;
  return [
    `公開観測 (手で編集。確認 ${v.reviewedOn}・期限 ${v.expiresOn})`,
    ...v.items.map((o: Row) => line(o.category, o.state, o.title, o.summary, `次: ${o.nextCheck}`, o.publisher, o.url)),
  ].join("\n");
}

function question(v: Row): string {
  const context = v.market_context?.status === "ok" ? "" : `市場の確認票: ${v.market_context?.status ?? "なし"} (確認 ${String(v.market_context?.reviewed_at ?? "—").slice(0, 10)}・期限 ${v.market_context?.expires_on ?? "—"})`;
  const head = `${v.schema} ${v.date}。問いは検証の入口で、答えでも助言でもない`;
  if (v.abstained || !v.items.length) return [head, `見送り: ${v.abstention_reason}`, context].filter(Boolean).join("\n");
  return [head, context, ...v.items.flatMap((q: Row) => [
    `## ${q.role === "lead" ? "主問" : "候補"}: ${q.text}`,
    `前提: ${q.premise.join(" / ")}`,
    `反論: ${q.counterargument}`,
    `これで崩れる: ${q.falsification}`,
    `次に見る: ${q.next_observation}`,
    ...q.evidence.map((e: Row) => `根拠: ${line(e.title, e.evidence_status, e.original_url)}`),
  ])].filter(Boolean).join("\n");
}

const LEAN: Record<string, (v: Row) => string> = {
  "/api/calendar": calendar, "/api/almanac": almanac, "/api/compliance": rights, "/api/sources": sources,
  "/api/observations": observations, "/api/1q/today": question, "/api/1q/questions": question,
};
export const hasLean = (path: string) => Object.hasOwn(LEAN, path);

/** 本文 (JSON) を短い形にする。形が違えば、削らず元のまま返す */
export function leanText(path: string, raw: string): string {
  if (!hasLean(path)) return raw;
  try { return LEAN[path](JSON.parse(raw) as Row); } catch { return raw; }
}

/* ---------- 何段も掘る ---------- */

interface Doc { box: string; title: string; body: string; shown: string }
interface Step { term: string; from: string; found: Doc[] }
export interface DeepStats { hops: number; searches: number; candidates: number; kept: number; sources: number; tokens: number; ms: number }

/** 読む公開面。順番は 問い → 観測 → 予定 → 一次資料 → 暦 */
const BOXES: [string, string, (v: Row) => Doc[]][] = [
  ["/api/1q/questions", "問い", (v) => [
    ...v.items.map((q: Row) => ({ title: q.text, body: [q.next_observation, ...q.premise].join(" "), shown: line(q.text, `次に見る: ${q.next_observation}`) })),
    ...(v.market_context?.items ?? []).map((m: Row) => ({ title: m.title, body: `${m.topic} ${m.region} ${m.fact} ${m.nextCheck}`, shown: line(m.date, m.title, m.fact, `次: ${m.nextCheck}`, m.publisher, m.url) })),
  ]],
  ["/api/observations", "観測", (v) => v.items.map((o: Row) => ({ title: o.title, body: `${o.summary} ${o.nextCheck} ${o.publisher}`, shown: line(o.title, o.summary, `次: ${o.nextCheck}`, o.url) }))],
  ["/api/calendar", "予定", (v) => v.schedule.map((r: Row) => ({ title: r.title, body: (r.watch ?? []).join(" "), shown: schedule(r) }))],
  ["/api/sources", "一次資料", (v) => v.items.map((s: Row) => ({ title: s.publisher, body: `${s.coverage} ${s.region}`, shown: source(s) }))],
  ["/api/almanac", "暦", (v) => v.events.map((e: Row) => ({ title: e.title, body: "", shown: line(`${minute(e.at)} UTC`, e.title) }))],
];

const norm = (s: string) => s.normalize("NFKC").toLowerCase();
/** どの行にも出て、たどっても意味が無い語 */
const PLAIN = new Set(["確認", "公表", "資料", "統計", "発表", "公式", "情報", "月次", "週次", "日次", "年次", "系列", "定義", "対象", "提供", "正式", "最新", "一次", "開示", "比較", "国内", "国際", "各国", "米国", "日本", "世界", "データ", "ページ", "機関", "動向", "改定", "判断", "市場", "発表予定", "時刻未定", "原系列", "系列定義", "公式確認", "前月値", "the", "and", "for", "data", "米国発表"]);

/** 手がかりになる語。漢字 2 字以上・カタカナ 3 字以上の並びと、英大文字で始まる 2 字以上の語 */
export function terms(text: string): string[] {
  const t = text.normalize("NFKC");
  return [...new Set([...(t.match(/\p{sc=Han}{2,8}|[\p{sc=Katakana}ー]{3,}|\b[A-Z][A-Za-z]{1,}\b/gu) ?? [])])].filter((w) => !PLAIN.has(w.toLowerCase()));
}

export async function deep(args: Record<string, unknown>, get: ApiGet, allow: Allow, now: () => number = Date.now): Promise<{ text: string; stats: DeepStats }> {
  const started = now();
  const q = String(args.query ?? "").trim().slice(0, 120);
  if (!q) throw new Error("query が空です");
  const int = (v: unknown, fallback: number, max: number) => Math.min(max, Math.max(1, Math.floor(Number(v) || fallback)));
  const hops = int(args.hops, 3, 5), width = int(args.width, 3, 4);
  const failed: string[] = [], stopped: string[] = [];
  const docs: Doc[] = [];

  await Promise.all(BOXES.map(async ([path, box, rows], order) => {
    // 権利台帳が止めている面は、読まずに「停止中」と書く
    if (!allow(path)) { stopped.push(box); return; }
    try {
      const pages: Row[] = [];
      for (let offset: number | null = 0; offset !== null && pages.length < 8;) {
        const res = await get(path === "/api/calendar" ? `${path}?days=90` : path === "/api/sources" ? `${path}?limit=12&offset=${offset}` : path);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const v = await res.json() as Row;
        if (path === "/api/observations" && v.status !== "ok") throw new Error(`期限切れ ${v.expiresOn}`);
        pages.push(v);
        offset = path === "/api/sources" ? (v.nextOffset ?? null) : null;
      }
      docs.push(...pages.flatMap(rows).map((d) => ({ ...d, box, order })));
    } catch (e) { failed.push(`${box} (${(e as Error).message})`); }
  }));
  // 読み終わった順ではなく、決めた順に並べる (同じ入力なら同じ答えにする)
  docs.sort((a, b) => (a as Doc & { order: number }).order - (b as Doc & { order: number }).order);

  const text = new Map(docs.map((d) => [d, norm(`${d.title} ${d.body}`)]));
  const hits = (term: string) => { const words = norm(term).split(/\s+/).filter(Boolean); return docs.filter((d) => words.every((w) => text.get(d)!.includes(w))); };
  const seen = new Set<Doc>();
  const used = new Set<string>();
  const steps: Step[][] = [];
  let searches = 0, candidates = 0;
  const search = (term: string, from: string, limit: number): Step => {
    searches += 1;
    used.add(norm(term));
    const found = hits(term).filter((d) => !seen.has(d));
    candidates += found.length;
    // 1 つの箱が先頭を占めないよう、箱ごとに 1 件ずつ取る
    const turn = new Map<string, number>();
    const take = found.map((d) => { const n = turn.get(d.box) ?? 0; turn.set(d.box, n + 1); return { d, n }; })
      .sort((a, b) => a.n - b.n).slice(0, limit).map((x) => x.d);
    for (const d of take) seen.add(d);
    return { term, from, found: take };
  };

  let layer = [search(q, "", 8)];
  // 文で聞かれて 1 件も当たらないときは、文の中の語で探し直す
  if (!layer[0].found.length) layer = terms(q).slice(0, width).map((t) => search(t, "", 5));
  steps.push(layer);
  const next = () => {
    const pool = new Map<string, { from: string; ahead: number; all: number }>();
    for (const s of steps.at(-1)!) for (const d of s.found) for (const t of terms(`${d.title} ${d.body}`)) {
      if (pool.has(t) || [...used].some((u) => u.includes(norm(t)) || norm(t).includes(u))) continue;
      const all = hits(t);
      const ahead = all.filter((x) => !seen.has(x)).length;
      // 先がある語だけ。どこにでも出る語 (全体の 1/4 超) は手がかりにしない
      if (ahead && all.length <= Math.max(4, docs.length / 4)) pool.set(t, { from: s.term, ahead, all: all.length });
    }
    return [...pool].sort((a, b) => a[1].all - b[1].all || b[0].length - a[0].length || (a[0] < b[0] ? -1 : 1));
  };
  while (steps.length < hops) {
    const picked: Step[] = [];
    for (const [t, { from }] of next()) {
      if (picked.length === width) break;
      const s = search(t, from, 3);
      if (s.found.length) picked.push(s);
    }
    if (!picked.length) break;
    steps.push(picked);
  }

  const out = [`「${q}」を ${steps.length} 段。つながりは同じ語が出たというだけで、因果でも予測でも投資助言でもない`];
  if (!seen.size) out.push("公開中の面には見つからない (世の中に無いという意味ではない)");
  for (const [i, layerSteps] of steps.entries()) for (const s of layerSteps) {
    if (!s.found.length) continue;
    out.push(i ? `## ${i + 1} 段目: ${s.from} → ${s.term}` : `## 1 段目${s.term === q ? "" : `: ${s.term}`}`, ...s.found.map((d) => `[${d.box}] ${clip(d.shown, 420)}`));
  }
  const rest = next().slice(0, 4).map(([t]) => t);
  if (rest.length) out.push(`次の手がかり: ${rest.join("、")}`);
  if (stopped.length) out.push(`停止中で読まなかった面: ${stopped.join("、")}`);
  if (failed.length) out.push(`読めなかった面: ${failed.join("、")}`);
  const body = out.join("\n");
  return { text: body, stats: { hops: steps.length, searches, candidates, kept: seen.size, sources: new Set([...seen].map((d) => d.box)).size, tokens: estimateTokens(body), ms: now() - started } };
}

/* ---------- 効率の指標 ---------- */

const TASKS: [string, string][] = [["予定", "/api/calendar"], ["暦", "/api/almanac"], ["権利台帳", "/api/compliance"], ["一次資料", "/api/sources"], ["今日の問い", "/api/1q/today"]];
const saved = (a: number, b: number) => (a > 0 ? Math.round((1 - b / a) * 1000) / 10 : null);

/** gentaron.efficiency/1。CELINT の celint_metrics と同じ形で返す */
export async function metrics(args: Record<string, unknown>, get: ApiGet, allow: Allow, tools: unknown[], now: () => number = Date.now) {
  const tasks: Row[] = [];
  for (const [task, path] of TASKS.filter(([, p]) => allow(p))) {
    const started = now();
    const res = await get(path);
    if (!res.ok) { tasks.push({ task, error: `HTTP ${res.status}` }); continue; }
    const raw = await res.text(), short = leanText(path, raw);
    const fullTokens = estimateTokens(raw), leanTokens = estimateTokens(short);
    tasks.push({ task, fullTokens, leanTokens, savedPercent: saved(fullTokens, leanTokens), lines: short.split("\n").length - 1, ms: now() - started });
  }
  const done = tasks.filter((t) => !t.error);
  const sum = (k: string) => done.reduce((n, t) => n + t[k], 0);
  const { stats } = await deep({ query: args.query ?? "物価" }, get, allow, now);
  const { hops, searches, candidates, kept, sources: boxes, tokens, ms } = stats;
  return {
    schema: "gentaron.efficiency/1", variant: "QAIZ (公開版)", measuredAt: new Date(now()).toISOString(), method: "見積もり (同じ物差しで前後を比べる値)",
    toolListTokens: estimateTokens(JSON.stringify(tools)), toolCount: tools.length,
    total: done.length ? { fullTokens: sum("fullTokens"), leanTokens: sum("leanTokens"), savedPercent: saved(sum("fullTokens"), sum("leanTokens")) } : null,
    tasks,
    depth: { hops, searches, candidates, kept, sources: boxes, tokens, tokensPerItem: kept ? Math.round(tokens / kept) : null, ms },
  };
}
