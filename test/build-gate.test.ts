/**
 * ビルドゲート (scripts/build-gate.mjs) の検査。
 * 実際に wrangler を通した実証 (失敗するコミットが成果物にならない) は
 * docs/RELEASE_VERIFICATION.md に手順と結果を残している。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { decideMode, resolveCommit, isDirty, renderBuildInfo, upstreamVerified } from "../scripts/build-gate.mjs";
import { execFileSync } from "node:child_process";
import { BUILD } from "../src/build-info.ts";

const SHA = "1d6f953a344a0cc076b934a60a1c566ef38bb7e5"; // pragma: allowlist secret (公開済みのコミット SHA)
const gitOk = (out: Record<string, string>) => (cmd: string, args: string[]) => {
  const k = `${cmd} ${args.join(" ")}`;
  if (k in out) return out[k];
  throw new Error("not found");
};

test("gate: dev と types だけを検証省略にし、deploy・versions upload・不明なコマンドは本番扱いにする", () => {
  assert.equal(decideMode("dev"), "dev");
  assert.equal(decideMode("types"), "dev");
  for (const c of ["deploy", "versions upload", "", undefined, "something-new"]) assert.equal(decideMode(c), "release", String(c));
});

test("gate: コミットは git を優先し、無ければ CI の環境変数。どれも無ければ null (推測しない)", () => {
  assert.deepEqual(resolveCommit(gitOk({ "git rev-parse HEAD": SHA + "\n" }), {}), { commit: SHA, source: "git" });
  assert.deepEqual(resolveCommit(gitOk({}), { WORKERS_CI_COMMIT_SHA: SHA }), { commit: SHA, source: "env:WORKERS_CI_COMMIT_SHA" });
  assert.deepEqual(resolveCommit(gitOk({}), { GITHUB_SHA: SHA }), { commit: SHA, source: "env:GITHUB_SHA" });
  assert.deepEqual(resolveCommit(gitOk({}), { GITHUB_SHA: "main" }), { commit: null, source: null });
  assert.deepEqual(resolveCommit(gitOk({ "git rev-parse HEAD": "fatal" }), {}), { commit: null, source: null });
});

test("gate: 生成ファイル自身の変更は無視し、それ以外の追跡ファイルの変更は dirty とする", () => {
  const st = (o: string, ignoredInPublic = "") => gitOk({
    "git status --porcelain --untracked-files=all": o,
    "git status --porcelain --ignored=matching --untracked-files=all -- public": ignoredInPublic,
  });
  assert.equal(isDirty(st("")), false);
  assert.equal(isDirty(st(" M src/build-info.ts\n")), false);
  assert.equal(isDirty(st(" M src/build-info.ts\n M src/index.ts\n")), true);
  // 未追跡のファイルも成果物に入りうる (public/ に置けばアップロードされる)
  assert.equal(isDirty(st("?? public/untracked.html\n")), true);
  assert.equal(isDirty(st("?? src/new.ts\n")), true);
  assert.equal(isDirty(st("?? wrangler.jsonc\n")), true, "ルート直下の未追跡ファイル (設定) は成果物に効きうる");
  // 成果物に入らない研究の出力では止めない
  assert.equal(isDirty(st("?? research/experiments/R001_x.json\n?? lab/out.csv\n")), false);
  assert.equal(isDirty(st("?? configs/extra.json\n")), true, "configs/ は src から import される");
  // .gitignore 済みでも public/ に置けば公開される
  assert.equal(isDirty(st("", "!! public/.env.local\n!! public/debug.log\n")), true);
  assert.equal(isDirty(st("", "!! public/.DS_Store\n!! public/img/.DS_Store\n")), false, ".DS_Store だけでは止めない");
  assert.equal(isDirty(gitOk({})), null, "確認できなければ null (clean と見なさない)");
});

test("gate: コミットされている src/build-info.ts は既定値 (ビルド結果をコミットしていない)", () => {
  // 作業ツリーではなくコミット済みの内容を見る。手元でビルドした後でもテストは壊れず、
  // 生成物をコミットしたときだけ落ちる (独立検証: 2 回目のビルドがこのテストで必ず落ちていた)
  let committed: string;
  try {
    committed = execFileSync("git", ["show", "HEAD:src/build-info.ts"], { cwd: import.meta.dirname + "/..", encoding: "utf8" });
  } catch {
    // git が無い環境では作業ツリーの値で代用する
    assert.equal(BUILD.gate, "none");
    return;
  }
  assert.match(committed, /commit: null,/);
  assert.match(committed, /gate: "none",/);
  assert.doesNotMatch(committed, /[0-9a-f]{40}/, "生成された build-info.ts がコミットされている");
});

test("gate: 再検査の省略は GitHub Actions の中で、検査済みと同じコミットのときだけ", () => {
  const ok = { GITHUB_ACTIONS: "true", GITHUB_SHA: SHA, QAIZ_VERIFIED_SHA: SHA };
  assert.equal(upstreamVerified(ok, SHA), true);
  assert.equal(upstreamVerified({ QAIZ_VERIFIED_SHA: SHA }, SHA), false, "手元で変数を設定しただけで省いた");
  assert.equal(upstreamVerified({ ...ok, GITHUB_SHA: "0".repeat(40) }, SHA), false);
  assert.equal(upstreamVerified({ ...ok, QAIZ_VERIFIED_SHA: "0".repeat(40) }, SHA), false);
  assert.equal(upstreamVerified(ok, null), false);
});

test("gate: 生成する TypeScript は既定値のファイルと同じ形で、値を JSON として埋め込む", () => {
  const src = renderBuildInfo({ commit: SHA, gate: "verified", checks: ["typecheck", "test"] });
  assert.match(src, /import type \{ BuildInfo \} from "\.\/build-info\.types\.ts";/);
  assert.match(src, /export const BUILD: BuildInfo = \{/);
  assert.ok(src.includes(`"commit": "${SHA}"`));
  // 既定値のファイルも同じ型の import と export を持つ (形が揃っていないと tsc がどちらかで落ちる)
  const placeholder = readFileSync(import.meta.dirname + "/../src/build-info.ts", "utf8");
  assert.match(placeholder, /import type \{ BuildInfo \} from "\.\/build-info\.types\.ts";/);
  assert.match(placeholder, /export const BUILD: BuildInfo = \{/);
});

test("gate: wrangler 自身が読んだ設定で、[build] がゲートを呼び、本番ドメインの routes が最上位にある", async () => {
  // 自前の正規表現ではなく wrangler のパーサーで読む。#105 の初版は [build] の下に routes を置いてしまい、
  // routes が build.routes として読まれて本番ドメインの宣言が消えていた (独立検証で確認)
  const { unstable_readConfig } = await import("wrangler");
  const cfg = unstable_readConfig({ config: import.meta.dirname + "/../wrangler.toml" }, { hideWarnings: true });
  assert.equal(cfg.build.command, "node scripts/build-gate.mjs");
  assert.deepEqual(Object.keys(cfg.build).sort(), ["command", "cwd", "watch_dir"].filter((k) => k in cfg.build).sort(),
    "build に想定外のキーがある (最上位のキーが [build] に吸い込まれている)");
  const routes = (cfg.routes ?? []) as { pattern?: string; custom_domain?: boolean }[];
  assert.ok(routes.some((r) => r.pattern === "minaeureka.fyi" && r.custom_domain === true), JSON.stringify(cfg.routes));
});
