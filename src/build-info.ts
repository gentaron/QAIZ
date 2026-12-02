/**
 * ビルド成果物の由来。**このファイルはビルド時に scripts/build-gate.mjs が上書きする。**
 *
 * リポジトリに入っているのは「ゲートを通っていない」ことを表す既定値だけ。
 * これが本番に出ていれば、ゲートを通らずにビルドされたということなので、
 * /api/health は commit: null と verified: false を返す。
 * 既定値以外の内容をコミットすると test/build-gate.test.ts が落ちる。
 */
import type { BuildInfo } from "./build-info.types.ts";

export type { BuildInfo };
export const BUILD: BuildInfo = {
  commit: null,
  commitSource: null,
  dirty: null,
  builtAt: null,
  gate: "none",
  checks: [],
  wranglerCommand: null,
  workersCi: null,
  schema: "qaiz.build-info/1",
};
