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
