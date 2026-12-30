// scripts/build-gate.mjs がビルド時に生成した。コミットしないこと (test/build-gate.test.ts が検出する)
import type { BuildInfo } from "./build-info.types.ts";

export type { BuildInfo };
export const BUILD: BuildInfo = {
  "commit": "3238394091aae560e3ebe9511e4880c4e3da275c",
  "commitSource": "git",
  "dirty": true,
  "builtAt": null,
  "gate": "skipped-dev",
  "checks": [],
  "wranglerCommand": "dev",
  "workersCi": false,
  "schema": "qaiz.build-info/1"
};
