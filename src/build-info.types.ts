/** ビルド成果物の由来の型。値は src/build-info.ts (ビルド時に生成) にある */
export interface BuildInfo {
  /** ビルドしたコミット (40 桁)。特定できなければ null */
  commit: string | null;
  /** commit をどこから得たか (git / env:NAME) */
  commitSource: string | null;
  /** 追跡中のファイルに未コミットの変更があったか */
  dirty: boolean | null;
  /** ビルド時刻 (ISO 8601, UTC) */
  builtAt: string | null;
  /** 何を通ってビルドされたか */
  gate: "verified" | "verified-upstream" | "skipped-dev" | "none";
  /** 検証したもの (gate=verified のとき) */
  checks: string[];
  /** 呼び出したコマンド (wrangler deploy / versions upload / dev ...) */
  wranglerCommand: string | null;
  /** Cloudflare Workers Builds でビルドされたか (WORKERS_CI) */
  workersCi: boolean | null;
  /** この形式の版 */
  schema: "qaiz.build-info/1";
}
