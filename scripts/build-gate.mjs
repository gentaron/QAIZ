#!/usr/bin/env node
/**
 * wrangler.toml の [build] から呼ばれるビルドゲート。
 *
 * wrangler は deploy / versions upload / dev / types のどれでも [build] を実行し、
 * 非ゼロで終われば中断する (wrangler 4.149.0 の run-custom-build.ts: throwOnError: true)。
 * つまり GitHub Actions でも Cloudflare Workers Builds でも手元でも、ここを必ず通る。
 *
 * やること:
 *   1. ビルドするコミットを特定する (git rev-parse HEAD。無理なら CI の環境変数)
 *   2. dev / types 以外 (= 本番やプレビューに出るビルド) では、
 *      - コミットを特定できない・追跡中のファイルに未コミットの変更がある → 中断
 *      - 型検査とテストを実行し、失敗 → 中断
 *        (GitHub Actions の deploy.yml は同じコミットを verify ジョブで検査済みなので、
 *         QAIZ_VERIFIED_SHA がこのコミットと一致するときだけ省く)
 *   3. 結果を src/build-info.ts に書き、成果物に埋め込む
 *
 * 環境変数 WRANGLER_COMMAND は wrangler が渡す (同ソースの runCommand)。
 * WORKERS_CI は Cloudflare Workers Builds の目印 (同ソースの CI 判定表)。
 */
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { checkPublicBoundary } from "./public-boundary.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT = path.join(root, "src", "build-info.ts");
const OUT_REL = "src/build-info.ts";
const SHA = /^[0-9a-f]{40}$/;

/** 本番に出してよいブランチ (リポジトリの既定ブランチ)。変えたら ci.yml / deploy.yml と合わせる */
export const PRODUCTION_BRANCH = "claude/quant-ai-cloudflare-deploy-956zyw";

/**
 * 本番デプロイ (wrangler deploy) を、このブランチから行ってよいか。
 *
 * 2026-12-02 14:27Z、既定ブランチ 5e1e5c5 のデプロイ直後の本番照合で、本番が 44678cc
 * (マージ前の PR ブランチの先頭) を返した。Cloudflare Workers Builds が PR ブランチの push でも
 * 本番にデプロイしていたため。レビュー・マージを経ていないコードが本番に出る経路になっていた。
 *
 * - Workers Builds (WORKERS_CI): WORKERS_CI_BRANCH が既定ブランチのときだけ。分からなければ拒否
 * - GitHub Actions: GITHUB_REF が既定ブランチのときだけ
 * - それ以外 (手元): 拒否しない (人の判断)。ゲートの他の条件 (検証・未変更) は満たす必要がある
 * versions upload (本番の配信を切り替えないプレビュー) はブランチを問わない。
 * WORKERS_CI_BRANCH は wrangler 4.149.0 のソースが読む変数名 (getWorkersCIBranchName) で確認した
 */
export function productionBranchCheck(wranglerCommand, env) {
  if ((wranglerCommand ?? "").trim() !== "deploy") return { ok: true, reason: null };
  if (env.WORKERS_CI) {
    const b = (env.WORKERS_CI_BRANCH ?? "").trim();
    if (b === PRODUCTION_BRANCH) return { ok: true, reason: null };
    return { ok: false, reason: b ? `Workers Builds のブランチ ${b} は既定ブランチではない` : "Workers Builds のブランチが分からない (WORKERS_CI_BRANCH が無い)" };
  }
  if (env.GITHUB_ACTIONS === "true") {
    const ref = (env.GITHUB_REF ?? "").trim();
    if (ref === `refs/heads/${PRODUCTION_BRANCH}`) return { ok: true, reason: null };
    return { ok: false, reason: `GitHub Actions の ${ref || "(ref 不明)"} は既定ブランチではない` };
  }
  return { ok: true, reason: null };
}

export function decideMode(wranglerCommand) {
  const cmd = (wranglerCommand ?? "").trim();
  // dev と types は本番に出ない。それ以外 (deploy, versions upload, 不明) は本番扱い
  return cmd === "dev" || cmd === "types" ? "dev" : "release";
}

export function resolveCommit(run, env) {
  try {
    const sha = run("git", ["rev-parse", "HEAD"]).trim();
    if (SHA.test(sha)) return { commit: sha, source: "git" };
  } catch { /* git が無い環境 */ }
  for (const name of ["WORKERS_CI_COMMIT_SHA", "GITHUB_SHA"]) {
    const v = (env[name] ?? "").trim().toLowerCase();
    if (SHA.test(v)) return { commit: v, source: `env:${name}` };
  }
  return { commit: null, source: null };
}

/**
 * 成果物の入力になりうる未追跡のファイルか。public/ (静的アセットとしてアップロード)、src/ と scripts/
 * (バンドルとビルド)、ルート直下 (wrangler の設定ファイル等) だけを数える。
 * research/ や lab/ の出力のように成果物に入らないものでは止めない (再検証の指摘)
 */
export function untrackedAffectsBuild(p) {
  // configs/ は src から JSON を import している (calendar.ts / physical/baseline.ts)
  return !p.includes("/") || /^(src|public|scripts|configs)\//.test(p);
}

/** 変更の内訳。tracked = 追跡中のファイルの変更、untracked = 成果物に入りうる未追跡のファイル */
export function workingTreeChanges(run) {
  const out = run("git", ["status", "--porcelain", "--untracked-files=all"]);
  const tracked = [];
  const untracked = [];
  for (const line of out.split("\n")) {
    if (!line.trim()) continue;
    const p = line.slice(3).trim();
    if (!p || p === OUT_REL) continue;
    if (line.startsWith("??")) {
      if (untrackedAffectsBuild(p)) untracked.push(p);
    } else tracked.push(p);
  }
  // public/ は静的アセットとしてそのままアップロードされる。.gitignore 済み (.env.* / *.log / dist/ 等) でも
  // 置けば公開されるので数える (再検証の 3 回目: 無視されたファイルが「clean」のまま公開されていた)
  const ignored = run("git", ["status", "--porcelain", "--ignored=matching", "--untracked-files=all", "--", "public"]);
  for (const line of ignored.split("\n")) {
    if (!line.startsWith("!!")) continue;
    const p = line.slice(3).trim();
    // macOS の Finder が作る .DS_Store は中身を持たないので止めない (4 回目の検証の指摘)
    if (/(^|\/)\.DS_Store$/.test(p)) continue;
    untracked.push(p);
  }
  return { tracked, untracked };
}

/**
 * 追跡中のファイルの変更、または成果物に入りうる未追跡のファイルがあれば dirty。
 * 未追跡でも public/ に置けばアップロードされるので、コミットと一致しない (独立検証で確認)。
 * 確認できなければ null (clean と見なさない)
 */
export function isDirty(run) {
  try {
    const { tracked, untracked } = workingTreeChanges(run);
    return tracked.length + untracked.length > 0;
  } catch {
    return null;
  }
}

/**
 * 検査済みのコミットとして再検査を省いてよいか。GitHub Actions の中 (deploy.yml) で、
 * verify ジョブと同じコミットのときだけ。手元で変数を設定しただけでは省かない
 */
export function upstreamVerified(env, commit) {
  const v = (env.QAIZ_VERIFIED_SHA ?? "").trim().toLowerCase();
  return !!commit && env.GITHUB_ACTIONS === "true" && v === commit && (env.GITHUB_SHA ?? "").trim().toLowerCase() === commit;
}

export function renderBuildInfo(info) {
  const lines = [
    "// scripts/build-gate.mjs がビルド時に生成した。コミットしないこと (test/build-gate.test.ts が検出する)",
    'import type { BuildInfo } from "./build-info.types.ts";',
    "",
    "export type { BuildInfo };",
    `export const BUILD: BuildInfo = ${JSON.stringify(info, null, 2)};`,
    "",
  ];
  return lines.join("\n");
}

function main() {
  checkPublicBoundary(root);
  const env = process.env;
  const run = (cmd, args) => execFileSync(cmd, args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  const wranglerCommand = env.WRANGLER_COMMAND ?? null;
  const mode = decideMode(wranglerCommand);
  const { commit, source } = resolveCommit(run, env);
  const dirty = isDirty(run);
  const fail = (msg) => {
    console.error(`[build-gate] 中断: ${msg}`);
    process.exit(1);
  };

  let gate = "skipped-dev";
  const checks = [];
  if (mode === "release") {
    const branch = productionBranchCheck(wranglerCommand, env);
    if (!branch.ok) fail(`本番デプロイは既定ブランチ (${PRODUCTION_BRANCH}) からだけ行う: ${branch.reason}。プレビューは wrangler versions upload を使う`);
    if (!commit) fail("ビルドするコミットを特定できない (git も CI の環境変数も無い)。由来の分からない成果物は出さない");
    if (dirty === null) fail("作業ツリーの状態を確認できない");
    if (dirty) {
      const { tracked, untracked } = workingTreeChanges(run);
      const parts = [
        ...(tracked.length ? [`未コミットの変更: ${tracked.slice(0, 5).join(", ")}`] : []),
        ...(untracked.length ? [`成果物に入りうる未追跡のファイル: ${untracked.slice(0, 5).join(", ")}`] : []),
      ];
      fail(`${parts.join(" / ")}。コミットと一致しない成果物は出さない`);
    }
    if (upstreamVerified(env, commit)) {
      gate = "verified-upstream";
      checks.push("github-actions:verify");
    } else {
      for (const [name, args] of [["typecheck", ["run", "typecheck"]], ["test", ["test"]]]) {
        console.log(`[build-gate] npm ${args.join(" ")}`);
        const r = spawnSync("npm", args, { cwd: root, stdio: "inherit", shell: process.platform === "win32" });
        if (r.status !== 0) fail(`npm ${args.join(" ")} が失敗した (status ${r.status})。このコミットは本番に出さない`);
        checks.push(name);
      }
      gate = "verified";
    }
  }

  const info = {
    commit,
    commitSource: source,
    dirty,
    // dev / types では時刻を入れない。入れると毎回内容が変わり、src/ を監視する wrangler dev が
    // 書き込みのたびに再ビルドして止まらなくなる (独立検証で 15 秒に 96 回を確認)
    builtAt: mode === "release" ? new Date().toISOString() : null,
    gate,
    checks,
    wranglerCommand,
    workersCi: env.WORKERS_CI ? true : false,
    schema: "qaiz.build-info/1",
  };
  const next = renderBuildInfo(info);
  let prev = null;
  try { prev = readFileSync(OUT, "utf8"); } catch { /* 無ければ書く */ }
  if (prev !== next) writeFileSync(OUT, next);
  console.log(`[build-gate] ${gate} commit=${commit ?? "unknown"} (${source ?? "-"}) dirty=${dirty} command=${wranglerCommand ?? "-"} workersCi=${info.workersCi}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
