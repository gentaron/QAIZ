/**
 * インテグリティ (由来・失敗の分類・件数の開示) の回帰テスト。
 * docs/INTEGRITY_AUDIT.md の各項目に対応する。正常系だけでなく、偽装・欠損の入力で
 * 「分からない」と正直に返すことを確かめる。
 */
import test from "node:test";
import assert from "node:assert/strict";

import { buildProvenance, commitLabel } from "../src/provenance.ts";
import type { BuildInfo } from "../src/build-info.types.ts";

const SHA = "1d6f953a344a0cc076b934a60a1c566ef38bb7e5"; // pragma: allowlist secret (公開済みのコミット SHA)
const OTHER = "e203e08386260a3681b7d0cff435f8e495e8ec4d"; // pragma: allowlist secret (公開済みのコミット SHA)
// ゲートを通っていない成果物 (リポジトリにコミットされている既定値と同じ形)。
// 作業ツリーの src/build-info.ts は手元のビルドで書き換わるので import しない (独立検証で 2 回目のビルドが落ちた原因)。
// コミット済みの内容が既定値であることは test/build-gate.test.ts が git show HEAD: で検査する
const PLACEHOLDER: BuildInfo = {
  commit: null, commitSource: null, dirty: null, builtAt: null, gate: "none", checks: [],
  wranglerCommand: null, workersCi: null, schema: "qaiz.build-info/1",
};
const built = (over: Partial<BuildInfo> = {}): BuildInfo => ({
  commit: SHA, commitSource: "git", dirty: false, builtAt: "2026-12-02T10:00:00.000Z", gate: "verified",
  checks: ["typecheck", "test"], wranglerCommand: "deploy", workersCi: true, schema: "qaiz.build-info/1", ...over,
});

test("由来: 検証ゲートを通り、未コミットの変更がない成果物だけを検証済みのコミットとして返す", () => {
  const p = buildProvenance(built(), {});
  assert.equal(p.commit, SHA);
  assert.equal(p.verified, true);
  assert.equal(p.note, null);
  assert.equal(buildProvenance(built({ gate: "verified-upstream" }), {}).commit, SHA);
});

test("由来: Workers Builds が変数なしで上書きしても、成果物に埋め込んだコミットは残る (ZERO-001 の再現条件)", () => {
  // 2026-12-02 09:28 UTC: deploy.yml の --var が消え、本番が commit=null を返した。
  // 埋め込みなら env が空でもコミットを返す
  const p = buildProvenance(built({ workersCi: true }), {});
  assert.equal(p.commit, SHA);
  assert.equal(p.deployVar, null);
  assert.equal(p.workersCi, true);
});

test("由来: リポジトリの既定値 (ゲートを通っていない成果物) は検証済みとして扱わない", () => {
  const p = buildProvenance(PLACEHOLDER, { QAIZ_COMMIT_SHA: SHA });
  assert.equal(p.commit, null, "注入された変数だけで検証済みと名乗らない");
  assert.equal(p.verified, false);
  assert.match(p.note!, /埋め込まれていない/);
  assert.equal(commitLabel(PLACEHOLDER), "unverified:none");
});

test("由来: 未コミットの変更を含む・dev で検証を省いた成果物は検証済みにしない", () => {
  assert.equal(buildProvenance(built({ dirty: true }), {}).commit, null);
  assert.equal(buildProvenance(built({ dirty: null }), {}).commit, null);
  assert.equal(buildProvenance(built({ gate: "skipped-dev" }), {}).commit, null);
  assert.match(buildProvenance(built({ gate: "skipped-dev" }), {}).note!, /検証を通っていない/);
});

test("由来: SHA の形でない値・短縮 SHA・HTML は受け取らない", () => {
  for (const bad of ["1d6f953", "<script>alert(1)</script>", SHA.toUpperCase(), SHA + "0", "main"]) {
    assert.equal(buildProvenance(built({ commit: bad }), {}).commit, null, bad);
    const v = buildProvenance(built(), { QAIZ_COMMIT_SHA: bad });
    assert.equal(v.deployVar, null, bad);
    assert.match(v.note!, /16 進数でない/);
  }
  assert.equal(buildProvenance(built(), { QAIZ_DEPLOY_SOURCE: "<b>x</b>" }).source, null);
});

test("由来: 注入した SHA と成果物の SHA が食い違えば、そう報告する", () => {
  const p = buildProvenance(built(), { QAIZ_COMMIT_SHA: OTHER });
  assert.equal(p.deployVarMatches, false);
  assert.match(p.note!, /食い違う/);
  assert.equal(buildProvenance(built(), { QAIZ_COMMIT_SHA: SHA }).deployVarMatches, true);
});

/* ---------------- AI の失敗分類 ---------------- */

import { classifyAiError, describeAiFailure, sanitizeMessage } from "../src/ai/errors.ts";

const aiErr = (msg: string, name = "AiError") => Object.assign(new Error(msg), { name });

test("AI: 失敗をメッセージの語で分類し、当てはまらなければ unknown (推測しない)", () => {
  assert.equal(classifyAiError(aiErr("you have used up your daily free allocation of 10,000 neurons")).class, "budget");
  assert.equal(classifyAiError(aiErr("429 Too Many Requests")).class, "rate-limit");
  assert.equal(classifyAiError(aiErr("The operation timed out")).class, "timeout");
  assert.equal(classifyAiError(aiErr("No such model @cf/foo")).class, "model");
  assert.equal(classifyAiError(aiErr("Input is too long for context length")).class, "input");
  assert.equal(classifyAiError(aiErr("")).class, "unknown");
  assert.equal(classifyAiError("string thrown").class, "unknown");
});

test("AI: 理由の文に分類・名前・メッセージが残る (名前だけで潰さない)", () => {
  const s = describeAiFailure(classifyAiError(aiErr("daily free allocation exceeded")));
  assert.match(s, /budget/);
  assert.match(s, /AiError/);
  assert.match(s, /allocation/);
});

test("AI: メッセージの制御文字・双方向制御文字を消し、長さを切る", () => {
  const s = sanitizeMessage("a\u0000b‮c\n" + "x".repeat(500));
  assert.ok(!/[\u0000‮\n]/.test(s));
  assert.ok(s.length <= 160);
});

/* ---------------- 品質: 異常値の総数と分類 ---------------- */

import { ANOMALY_SAMPLE, findAnomalies } from "../src/quality.ts";
import type { InstrumentRecord } from "../src/types.ts";

const rec = (symbol: string, f: Record<string, number>, last = 100) => ({
  instrument: { symbol, assetClass: "equity" },
  price: { last, r1d: 0 },
  fundamentals: f,
}) as unknown as InstrumentRecord;

test("品質: 異常値は全件数え、赤字の PER を誤りと呼ばずに計算不能として分ける", () => {
  const list = Array.from({ length: ANOMALY_SAMPLE + 15 }, (_, i) => rec(`S${i}`, { priceToBook: 142 }));
  list.push(rec("LOSS", { trailingPE: -4 }), rec("DIV", { dividendYield: 5.2 }), rec("ZERO", {}, 0));
  const all = findAnomalies(list);
  assert.equal(all.length, ANOMALY_SAMPLE + 18, "標本数で切り捨てていない");
  const byClass = (sym: string) => all.find((a) => a.symbol === sym)!.class;
  assert.equal(byClass("LOSS"), "not-computable");
  assert.equal(byClass("DIV"), "unit-suspect");
  assert.equal(byClass("ZERO"), "out-of-domain");
  assert.equal(byClass("S0"), "out-of-domain");
});

/* ---------------- ZERO-013: 異常値の全件経路 ---------------- */

import { readFileSync } from "node:fs";

test("ZERO-013: 標本 40 件とは別に、全件を返す API と画面からのリンクがある", () => {
  const src = readFileSync(import.meta.dirname + "/../src/index.ts", "utf8");
  assert.match(src, /case path === "\/api\/quality\/anomalies": \{[\s\S]*?const all = findAnomalies\(list\);[\s\S]*?total: all\.length,[\s\S]*?anomalies: all,/);
  assert.match(src, /path === "\/api\/quality\/anomalies" \|\|/, "レコードを読み込まずに空の一覧を返してしまう");
  const html = readFileSync(import.meta.dirname + "/../legacy/public/index.html", "utf8");
  assert.match(html, /href="\/api\/quality\/anomalies"/);
});

test("エントリ: src/index.ts は default のハンドラとクラス (関数) 以外を export しない (workerd が起動を拒む)", async () => {
  const mod = (await import("../src/index.ts")) as Record<string, unknown>;
  for (const [k, v] of Object.entries(mod)) {
    if (k === "default") {
      assert.equal(typeof (v as { fetch?: unknown }).fetch, "function");
      continue;
    }
    assert.equal(typeof v, "function", `export ${k} は ${typeof v} (handler でもクラスでもない)`);
  }
});

/* ---------------- ZERO-022: 予算切れは標本 40 件を超えても数える ---------------- */

import { FetchBudget } from "../src/datasources/http.ts";

test("ZERO-022: FetchBudget は 40 件の標本を超えた予算切れも総数・種類別に数える", () => {
  const b = new FetchBudget(1);
  assert.equal(b.take("chart:A"), true);
  for (let i = 0; i < 70; i++) b.take(`chart:S${i}`);
  for (let i = 0; i < 30; i++) b.take(`fundamentals:S${i}`);
  assert.equal(b.skipped.length, 40, "標本は 40 件");
  assert.equal(b.skippedCount, 100, "標本の上限で総数が切れた");
  assert.deepEqual(b.skippedByKind, { chart: 70, fundamentals: 30 });
});

/* ---------------- ストアのエラー応答を「壊れている」と誤読しない ---------------- */

import { CorruptValueError, kvGetLarge } from "../src/storage.ts";
import type { Env } from "../src/types.ts";

test("storage: DO のエラー応答は一時的な失敗として例外にし、CorruptValueError (作り直し) にしない", async () => {
  let call = 0;
  const stub = {
    fetch: async () => {
      call++;
      // 1 回目 (ヘッダの get) は正常、2 回目 (分割片の mget) はエラー応答
      if (call === 1) return new Response(JSON.stringify({ value: { __large: 2, parts: 2, chars: 10 } }));
      return new Response(JSON.stringify({ error: "bad request" }), { status: 400 });
    },
  };
  const env = { STORE: { idFromName: () => ({}), get: () => stub } } as unknown as Env;
  await assert.rejects(kvGetLarge(env, "records:v2", { strict: true }), (e: unknown) => {
    assert.ok(!(e instanceof CorruptValueError), "エラー応答を『壊れている』と誤読した (破壊的な作り直しに化ける)");
    assert.match(String(e), /HTTP 400/);
    return true;
  });
});
