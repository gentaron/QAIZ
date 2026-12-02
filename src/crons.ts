/**
 * cron の式。wrangler.toml の [triggers] crons と一致させること (test/physical.test.ts が検査する)。
 * src/index.ts から分けた: エントリモジュールは handler とクラス以外を export しない (workerd の制約)
 */
export const PHYSICAL_CRON = "23 */3 * * *";
