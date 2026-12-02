#!/usr/bin/env node
/**
 * docs/zero_defect_ledger.json (正本) から docs/ZERO_DEFECT_LEDGER.md を生成する。
 *   node scripts/render-ledger.mjs          生成
 *   node scripts/render-ledger.mjs --check  生成物が古ければ失敗 (CI で使う)
 * 件数の等式 (総数 = 解消済み + 未解決) と状態の規則は test/ledger.test.ts が検査する。
 */
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SRC = path.join(root, "docs", "zero_defect_ledger.json");
const OUT = path.join(root, "docs", "ZERO_DEFECT_LEDGER.md");

/** 解消済みと数える状態。FIXED は「コードを変えた」だけで、検証済みではないので含めない */
export const RESOLVED = ["VERIFIED", "PRODUCTION_VERIFIED"];
export const BLOCKED = ["BLOCKED"];

export function summarize(defects) {
  const by = (k) => Object.fromEntries([...new Set(defects.map((d) => d[k]))].sort().map((v) => [v, defects.filter((d) => d[k] === v).length]));
  const resolved = defects.filter((d) => RESOLVED.includes(d.status)).length;
  return {
    total: defects.length,
    resolved,
    unresolved: defects.length - resolved,
    productionVerified: defects.filter((d) => d.status === "PRODUCTION_VERIFIED").length,
    blocked: defects.filter((d) => BLOCKED.includes(d.status)).length,
    byStatus: by("status"),
    bySeverity: by("severity"),
  };
}

const cell = (x) => String(Array.isArray(x) ? (x.length ? x.join("<br>") : "—") : x || "—").replace(/\|/g, "\\|").replace(/\n/g, " ");

export function render(doc) {
  const s = summarize(doc.defects);
  const lines = [
    "# PROJECT ZERO — 欠陥台帳",
    "",
    "> このファイルは `docs/zero_defect_ledger.json` から `node scripts/render-ledger.mjs` で生成する。手で編集しない。",
    "",
    `更新: ${doc.updatedAt} / 形式: ${doc.schema}`,
    "",
    "## 件数",
    "",
    "| 項目 | 件数 |",
    "|---|---|",
    `| 欠陥の総数 | ${s.total} |`,
    `| 解消済み (VERIFIED + PRODUCTION_VERIFIED) | ${s.resolved} |`,
    `| うち本番で確認済み (PRODUCTION_VERIFIED) | ${s.productionVerified} |`,
    `| 未解決 (それ以外すべて。FIXED = コード変更済みだが未検証、を含む) | ${s.unresolved} |`,
    `| うち権限・外部制約で保留 (BLOCKED) | ${s.blocked} |`,
    "",
    `総数 ${s.total} = 解消済み ${s.resolved} + 未解決 ${s.unresolved}`,
    "",
    "状態別: " + Object.entries(s.byStatus).map(([k, v]) => `${k} ${v}`).join(" / "),
    "",
    "深刻度別: " + Object.entries(s.bySeverity).map(([k, v]) => `${k} ${v}`).join(" / "),
    "",
    "## 一覧",
    "",
    "| ID | 深刻度 | 状態 | 欠陥 | 根本原因 | 修正コミット |",
    "|---|---|---|---|---|---|",
    ...doc.defects.map((d) => `| ${d.id} | ${d.severity} | ${d.status} | ${cell(d.title)} | ${cell(d.rootCause)} | ${cell(d.commits)} |`),
    "",
    "## 詳細",
    "",
  ];
  for (const d of doc.defects) {
    lines.push(`### ${d.id} ${d.title}`, "");
    for (const [k, label] of [
      ["component", "対象"], ["severity", "深刻度"], ["status", "状態"], ["discoveredAt", "発見"],
      ["condition", "発生条件"], ["reproduction", "再現手順"], ["expected", "期待される結果"], ["actual", "実際の結果"],
      ["impact", "影響範囲"], ["rootCause", "根本原因"], ["relatedData", "関連データ"], ["fix", "修正"],
      ["prevention", "再発防止"], ["tests", "テスト"], ["commits", "修正コミット"], ["ci", "CI"],
      ["independentVerification", "独立検証"],
      ["production", "本番検証"], ["residualRisk", "残存リスク"],
    ]) lines.push(`- **${label}**: ${cell(d[k])}`);
    lines.push("");
  }
  return lines.join("\n");
}

function main() {
  const doc = JSON.parse(readFileSync(SRC, "utf8"));
  const md = render(doc);
  if (process.argv.includes("--check")) {
    const cur = readFileSync(OUT, "utf8");
    if (cur !== md) {
      console.error("docs/ZERO_DEFECT_LEDGER.md が正本と食い違う。node scripts/render-ledger.mjs で再生成すること");
      process.exit(1);
    }
    return;
  }
  writeFileSync(OUT, md);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
