import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Blob as NodeBlob } from "node:buffer";

const html = readFileSync(import.meta.dirname + "/../legacy/public/index.html", "utf8");
test("copy and file download share the full collected snapshot", () => {
  assert.match(html, /id="copyall"/);
  assert.match(html, /id="downloadall"/);
  assert.match(html, /copyToClipboard\(COPY\.text\)/);
  assert.match(html, /const text = COPY\.text;\s*try\s*\{\s*downloadCopyFile\(text, COPY\.at, COPY\.state === "partial"\)/);
  // 収集中 (busy) は取らせない。取れるのは ready と partial だけ
  assert.match(html, /file\.disabled = !COPY\.text \|\| \(COPY\.state !== "ready" && COPY\.state !== "partial"\)/);
  // 未完了のページが残っても ready にしない
  assert.match(html, /COPY\.state = complete \? "ready" : "partial"/);
});

const loadDownload = () => html.match(/function downloadCopyFile\(text, at, partial\) \{[\s\S]*?\n\}(?=\nfunction toast)/);

test("download preserves over 200,000 characters of UTF-8 text without truncation", async () => {
  const source = loadDownload();
  assert.ok(source);
  const snapshots: NodeBlob[] = [];
  const events: string[] = [];
  const timers: (() => void)[] = [];
  const link = { href: "", download: "", style: { display: "" },
    click() { events.push("click"); }, remove() { events.push("remove"); } };
  const mockURL = {
    createObjectURL(blob: NodeBlob) { snapshots.push(blob); return "blob:qaiz-test"; },
    revokeObjectURL(url: string) { assert.equal(url, "blob:qaiz-test"); events.push("revoke"); }
  };
  const mockDocument = { createElement(tag: string) { assert.equal(tag, "a"); return link; },
    body: { appendChild(el: unknown) { assert.equal(el, link); events.push("append"); } } };
  const mockTimer = (fn: () => void, delay: number) => { assert.ok(delay >= 1000); timers.push(fn); };
  const download = new Function("Blob", "URL", "document", "setTimeout", source[0] + "\nreturn downloadCopyFile;")(
    NodeBlob, mockURL, mockDocument, mockTimer
  ) as (text: string, at: string) => string;
  const text = "市場観測|株式📈\n".repeat(25000) + "末尾\n";
  assert.ok(text.length > 200000);
  const name = download(text, "2026-12-02T00:00:00.000Z");
  assert.equal(name, "QAIZ-WF-2026-12-02T00-00-00-000Z.txt");
  assert.equal(link.download, name);
  assert.equal(link.href, "blob:qaiz-test");
  assert.equal(snapshots.length, 1);
  assert.equal(snapshots[0].type, "text/plain;charset=utf-8");
  assert.equal(await snapshots[0].text(), text);
  assert.deepEqual(events, ["append", "click", "remove"]);
  assert.equal(timers.length, 1);
  timers[0]();
  assert.deepEqual(events, ["append", "click", "remove", "revoke"]);
});

/* ---- 目録 (見出し) と完全性: 20 万 / 50 万 / 100 万文字 ---- */

import { createHash } from "node:crypto";

function loadCopyBuilders() {
  const pick = (re: RegExp) => { const m = html.match(re); assert.ok(m, String(re)); return m[0]; };
  const src = [
    pick(/const COPY_SCHEMA = [^\n]+/),
    pick(/function classifyCopyPage\(p\) \{[\s\S]*?\n\}/),
    pick(/const COPY_PAGE_LABEL = [^\n]+/),
    pick(/const COPY_DATASETS = \[[\s\S]*?\n\];/),
    pick(/const COPY_TIME_KEYS = [^\n]+/),
    pick(/function datasetCatalog\(state\) \{[\s\S]*?\n\}/),
    pick(/async function sha256Hex\(text\) \{[\s\S]*?\n\}/),
    pick(/async function buildCopyText\(pages, info\) \{[\s\S]*?\n\}/),
  ].join("\n");
  return new Function(src + "\nreturn { classifyCopyPage, buildCopyText, COPY_SCHEMA, datasetCatalog };")() as {
    datasetCatalog: (state: Record<string, unknown>) => { key: string; status: string; at: string | null }[];
    classifyCopyPage: (p: { renderError?: boolean; hasError?: boolean; hasLoading?: boolean }) => string;
    buildCopyText: (pages: { title: string; status: string; text: string }[], info: Record<string, string | null>) =>
      Promise<{ text: string; complete: boolean; failed: number }>;
    COPY_SCHEMA: string;
  };
}

const sha = (s: string) => createHash("sha256").update(Buffer.from(s, "utf8")).digest("hex");
const info = { createdAt: "2026-12-02T09:00:00.000Z", generatedAt: "2026-12-02T08:45:00.000Z", commit: null };

test("copy: ページの状態は 描画例外 / エラー表示 / 読み込み中 を完了と区別する", () => {
  const { classifyCopyPage } = loadCopyBuilders();
  assert.equal(classifyCopyPage({}), "ok");
  assert.equal(classifyCopyPage({ hasLoading: true }), "loading");
  assert.equal(classifyCopyPage({ hasError: true, hasLoading: true }), "error");
  assert.equal(classifyCopyPage({ renderError: true }), "error");
});

for (const size of [200_000, 500_000, 1_000_000]) {
  test(`copy: ${size.toLocaleString()} 文字超の本文を、日本語・絵文字・改行・末尾まで欠けずに入れ、SHA-256 が一致する`, async () => {
    const { buildCopyText, COPY_SCHEMA } = loadCopyBuilders();
    const unit = "市場観測|株式📈 改行\n";
    const big = unit.repeat(Math.ceil(size / unit.length)) + "末尾マーカー🔚";
    assert.ok(big.length > size);
    const pages = [{ title: "概況", status: "ok", text: "冒頭" }, { title: "スクリーナー", status: "ok", text: big }];
    const out = await buildCopyText(pages, info);
    assert.equal(out.complete, true);
    assert.ok(out.text.endsWith("末尾マーカー🔚\n"), "末尾が欠けた");
    assert.ok(out.text.includes(big), "本文が丸ごと入っていない");
    assert.match(out.text, new RegExp(`形式: ${COPY_SCHEMA.replace(/\./g, "\\.")}`));
    // 宣言どおり「見出しの後の空行の次から末尾まで」のハッシュになっている
    const hashLine = out.text.match(/本文 SHA-256 \([^)]*\): ([0-9a-f]{64})/);
    assert.ok(hashLine);
    const body = out.text.slice(out.text.indexOf("\n\n") + 2);
    assert.equal(hashLine[1], sha(body));
    // 1 文字でも変えればハッシュは合わない
    assert.notEqual(hashLine[1], sha(body.replace("末尾マーカー", "末尾マーカX")));
  });
}

test("copy: 未完了・エラーのページがあれば complete=false で、見出しと各ページに明示する (完了を装わない)", async () => {
  const { buildCopyText } = loadCopyBuilders();
  const out = await buildCopyText([
    { title: "概況", status: "ok", text: "a" },
    { title: "期待の検証", status: "loading", text: "読み込み中…" },
    { title: "物理", status: "error", text: "描画エラー: x" },
  ], info);
  assert.equal(out.complete, false);
  assert.equal(out.failed, 2);
  assert.match(out.text, /ページ: 全 3 \/ 完了 1 \/ 未完了・エラー 2/);
  assert.match(out.text, /未完了・エラーのページ: 期待の検証 \(読み込み未完了\), 物理 \(エラー\)/);
  assert.match(out.text, /==== 期待の検証 \[読み込み未完了\] ====/);
  assert.match(out.text, /単一時点の観測ではない/);
  assert.match(out.text, /コード: 不明/);
});

test("copy: スナップショット時刻は /api/meta から取り、存在しない S.meta を読まない (ZERO-004)", () => {
  assert.doesNotMatch(html, /S\.meta &&|S\.meta\.generatedAt/);
  assert.match(html, /const meta = await api\("\/api\/meta"\)/);
  assert.match(html, /generatedAt: meta && meta\.generatedAt/);
});

test("copy: データセット目録は、読込済み・時刻なし・未読込・取得失敗を区別し、統一時刻を作らない", async () => {
  const { datasetCatalog, buildCopyText } = loadCopyBuilders();
  const cat = datasetCatalog({
    overview: { generatedAt: "2026-12-02T09:15:00.000Z" },
    quality: { asOf: "2026-12-02T09:00:00.000Z" },
    physical: { series: [] },
    expectations: { __error: "HTTP 500" },
    calendar: { asOf: "not-a-date" },
  });
  const by = (k: string) => cat.find((c) => c.key === k)!;
  assert.deepEqual([by("overview").status, by("overview").at], ["読込済", "2026-12-02T09:15:00.000Z"]);
  assert.equal(by("quality").at, "2026-12-02T09:00:00.000Z");
  assert.equal(by("physical").status, "読込済 (時刻なし)");
  assert.equal(by("expectations").status, "取得失敗");
  assert.equal(by("calendar").status, "読込済 (時刻なし)", "日付として読めない値を時刻扱いしない");
  assert.equal(by("social").status, "未読込");
  // 失敗した読み込みは null を入れる。未読込 (undefined) と区別して「取得失敗」
  const failed = datasetCatalog({ corrReport: null, physStatus: null, validation: { r002: null, fc: { generatedAt: "2026-12-02T09:00:00.000Z" } } });
  const f = (k: string) => failed.find((c) => c.key === k)!;
  assert.equal(f("corrReport").status, "取得失敗");
  assert.equal(f("physStatus").status, "取得失敗");
  assert.equal(f("validation.r002").status, "取得失敗", "予測検証の片方が失敗しても読込済と出していた");
  assert.equal(f("validation.fc").status, "読込済");
  assert.equal(f("screener").status, "未読込");
  // 概況とスクリーナーは最初から null。読み込み中・未実行を「取得失敗」と言わない (再検証の指摘)
  const initial = datasetCatalog({ overview: null, screener: null });
  assert.equal(initial.find((c) => c.key === "overview")!.status, "未読込");
  assert.equal(initial.find((c) => c.key === "screener")!.status, "未読込");
  const out = await buildCopyText([{ title: "概況", status: "ok", text: "x" }], { ...info, datasets: cat } as never);
  assert.match(out.text, /データセット目録:\n  - 概況 \[overview\]: 読込済 generatedAt=2026-12-02T09:15:00.000Z/);
  assert.match(out.text, /期待の検証 \[expectations\]: 取得失敗/);
});
