/**
 * 欠陥台帳 (docs/zero_defect_ledger.json) の整合。台帳が自分に都合よく書かれていないかを機械的に見る。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { render, summarize, RESOLVED } from "../scripts/render-ledger.mjs";

const doc = JSON.parse(readFileSync(import.meta.dirname + "/../docs/zero_defect_ledger.json", "utf8")) as {
  statuses: string[];
  defects: Record<string, unknown>[];
};
const isEmpty = (x: unknown) => x === undefined || x === null || x === "" || x === "—" || (Array.isArray(x) && x.length === 0);

test("台帳: 状態は 8 種類に限り、ID は一意", () => {
  const ids = new Set<string>();
  for (const d of doc.defects) {
    assert.ok(doc.statuses.includes(d.status as string), `${d.id}: ${d.status}`);
    assert.ok(!ids.has(d.id as string), `${d.id} が重複`);
    ids.add(d.id as string);
    assert.ok(["critical", "high", "medium", "low"].includes(d.severity as string), `${d.id}: ${d.severity}`);
  }
});

test("台帳: FIXED 以上はコミットを、VERIFIED 以上はテストを、PRODUCTION_VERIFIED は本番の証拠を持つ", () => {
  for (const d of doc.defects) {
    if (["FIXED", "VERIFIED", "PRODUCTION_VERIFIED"].includes(d.status as string)) assert.ok(!isEmpty(d.commits), `${d.id}: コミットが無いのに ${d.status}`);
    if (RESOLVED.includes(d.status as string)) assert.ok(!isEmpty(d.tests), `${d.id}: テストが無いのに ${d.status}`);
    if (d.status === "PRODUCTION_VERIFIED") assert.ok(!/未確認|未実行/.test(String(d.production)) && !isEmpty(d.production), `${d.id}: 本番の証拠が無い`);
    if (d.status === "BLOCKED") assert.ok(!isEmpty(d.residualRisk) || !isEmpty(d.rootCause), `${d.id}: 保留の理由が無い`);
  }
});

test("台帳: 総数 = 解消済み + 未解決 (FIXED は解消済みに数えない)", () => {
  const s = summarize(doc.defects);
  assert.equal(s.total, doc.defects.length);
  assert.equal(s.total, s.resolved + s.unresolved);
  assert.equal(s.resolved, doc.defects.filter((d) => d.status === "VERIFIED" || d.status === "PRODUCTION_VERIFIED").length);
  assert.ok(!RESOLVED.includes("FIXED"));
});

test("台帳: Markdown は正本から生成したものと一致する", () => {
  const md = readFileSync(import.meta.dirname + "/../docs/ZERO_DEFECT_LEDGER.md", "utf8");
  assert.equal(md, render(doc as never));
});
