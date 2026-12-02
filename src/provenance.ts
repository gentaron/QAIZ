/**
 * 由来 (どのコミットのコードが動いているか)。
 * src/index.ts (Worker のエントリ) から分けた。エントリモジュールが文字列などを export すると、
 * workerd が「handler でない export」として起動を拒む (独立検証で wrangler dev が起動しないことを確認)。
 */
import type { BuildInfo } from "./build-info.ts";
import type { Env } from "./types.ts";

/**
 * いま動いているコードがどのコミットか。
 *
 * 根拠は **ビルド成果物に埋め込んだ BUILD** (scripts/build-gate.mjs が生成)。
 * 以前はデプロイ時に `wrangler deploy --var` で注入した値だけを見ていたが、Cloudflare
 * Workers Builds が同じコミットを変数なしで後からデプロイすると消えていた
 * (2026-12-02 09:28 UTC、e203e08 の本番照合が commit=null で失敗)。
 * 注入された変数は照合用に残す (deployVar)。
 *
 * 40 桁の 16 進数以外は受け取らない。ゲートを通っていない・未コミットの変更を含む成果物は
 * commit を返さない (検証済みのリリースとして扱わない)。
 */
export function buildProvenance(
  build: BuildInfo,
  env: Pick<Env, "QAIZ_COMMIT_SHA" | "QAIZ_DEPLOY_SOURCE">
): {
  commit: string | null;
  verified: boolean;
  gate: BuildInfo["gate"];
  builtAt: string | null;
  commitSource: string | null;
  workersCi: boolean | null;
  deployVar: string | null;
  deployVarMatches: boolean | null;
  source: string | null;
  note: string | null;
} {
  const SHA = /^[0-9a-f]{40}$/;
  const embedded = typeof build.commit === "string" && SHA.test(build.commit) ? build.commit : null;
  const clean = build.dirty === false;
  const verified = embedded !== null && clean && (build.gate === "verified" || build.gate === "verified-upstream");
  const raw = env.QAIZ_COMMIT_SHA ?? "";
  const deployVar = SHA.test(raw) ? raw : null;
  const src = env.QAIZ_DEPLOY_SOURCE && /^[a-z0-9-]{1,32}$/.test(env.QAIZ_DEPLOY_SOURCE) ? env.QAIZ_DEPLOY_SOURCE : null;
  let note: string | null = null;
  if (!embedded) note = "成果物にコミットが埋め込まれていない (ビルドゲートを通っていない)";
  else if (!clean) note = "未コミットの変更を含むビルド";
  else if (!verified) note = `検証を通っていないビルド (gate=${build.gate})`;
  else if (raw && !deployVar) note = "QAIZ_COMMIT_SHA が 40 桁の 16 進数でないため照合に使わない";
  else if (deployVar && deployVar !== embedded) note = "デプロイ時に注入した SHA と成果物の SHA が食い違う";
  return {
    commit: verified ? embedded : null,
    verified,
    gate: build.gate,
    builtAt: build.builtAt,
    commitSource: build.commitSource,
    workersCi: build.workersCi,
    deployVar,
    deployVarMatches: deployVar && embedded ? deployVar === embedded : null,
    source: src,
    note,
  };
}

/**
 * Worker が応答するレスポンス (/api/* と、Worker を経由して返す静的アセット) に付ける由来のヘッダ。
 * キャッシュから返るときも「作ったコード」が分かる。
 * 注意: wrangler.toml の [assets] は Worker より先に配信されるので、静的ページ (/ など) には付かない
 * (独立検証で確認)。静的ページのコードの版は、ページが読む /api/health の build で分かる
 */
export const COMMIT_HEADER = "X-QAIZ-Commit";
export const SERVED_BY_HEADER = "X-QAIZ-Served-By";
export function commitLabel(build: BuildInfo): string {
  const p = buildProvenance(build, {});
  return p.commit ?? `unverified:${build.gate}`;
}
