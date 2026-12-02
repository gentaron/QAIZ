/**
 * インテグリティ (由来・失敗の分類・件数の開示) の回帰テスト。
 * docs/INTEGRITY_AUDIT.md の各項目に対応する。正常系だけでなく、偽装・欠損の入力で
 * 「分からない」と正直に返すことを確かめる。
 */
import test from "node:test";
import assert from "node:assert/strict";

import { buildProvenance } from "../src/index.ts";

const SHA = "1d6f953a344a0cc076b934a60a1c566ef38bb7e5"; // pragma: allowlist secret (公開済みのコミット SHA)

test("由来: 注入された 40 桁の SHA だけをコミットとして返す", () => {
  const p = buildProvenance({ QAIZ_COMMIT_SHA: SHA, QAIZ_DEPLOY_SOURCE: "github-actions" });
  assert.equal(p.commit, SHA);
  assert.equal(p.source, "github-actions");
  assert.equal(p.note, null);
});

test("由来: SHA が無ければ null と理由を返す (推測で埋めない)", () => {
  const p = buildProvenance({});
  assert.equal(p.commit, null);
  assert.match(p.note!, /注入されていない/);
});

test("由来: SHA の形でない値・短縮 SHA・HTML は表示しない", () => {
  for (const bad of ["1d6f953", "<script>alert(1)</script>", SHA.toUpperCase(), SHA + "0", "main"]) {
    const p = buildProvenance({ QAIZ_COMMIT_SHA: bad });
    assert.equal(p.commit, null, bad);
    assert.match(p.note!, /16 進数でない/);
  }
  assert.equal(buildProvenance({ QAIZ_COMMIT_SHA: SHA, QAIZ_DEPLOY_SOURCE: "<b>x</b>" }).source, null);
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
