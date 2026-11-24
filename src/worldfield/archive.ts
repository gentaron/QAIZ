import type { Env } from "../types.ts";
import { kvGet, kvMget, kvPut, loadMeta } from "../storage.ts";
import { fetchWorldFeed } from "../integration.ts";
import { loadBoard } from "../physical/pipeline.ts";
import { buildState, stateChange } from "./state.ts";
import type { State } from "./state.ts";

/**
 * 日次アーカイブ。PIT ジャーナル (src/pit.ts) と同じ規律:
 *
 *   - 1 UTC 日 1 観測・先勝ち。上書きしない (「もっと早く知っていた」事実を消さない)
 *   - observedAt は実際に観測した時刻。遅れて記録した日は遅れた時刻のまま残す
 *   - 記録しなかった日は埋めない。合成の backfill をしない
 *
 * 専用の cron は足さない。物理データの cron (3 時間ごと) に相乗りし、その UTC 日で
 * まだ記録が無ければ記録する。通常は 00:23 UTC の回が書き、落ちても 03:23 の回が拾う。
 * cron の本数 (CLAUDE.md: 2 本) も、価格収集のサブリクエスト予算も増やさない。
 * 追加のサブリクエストは 1 回あたり DO 2〜5 本 + UNDERCURRENT 1 本 (その日の初回だけ)。
 */
const DAY = 86_400_000;
export const PREFIX = "worldfield:v1:";
const date = (t: number) => new Date(t).toISOString().slice(0, 10);
const key = (t: number) => PREFIX + date(t);

export async function observe(env: Env, now = Date.now()): Promise<State> {
  const [meta, world, physical] = await Promise.all([
    loadMeta(env).catch(() => null),
    fetchWorldFeed(env.UNDERCURRENT_INTELLIGENCE_URL),
    loadBoard(env).catch(() => null),
  ]);
  return buildState(meta, world, physical, now);
}

export type CaptureResult = "written" | "exists" | "clock-skew";

/** その UTC 日の最初の観測だけを書く */
export async function capture(
  env: Env,
  now = Date.now(),
  observeFn: (env: Env, now: number) => Promise<State> = observe,
): Promise<CaptureResult> {
  const k = key(now);
  if (await kvGet<State>(env, k)) return "exists";
  const state = await observeFn(env, now);
  // 観測に時間がかかって日付を跨いだら、その観測は翌日のキーに属する。今日の枠には書かない
  if (date(Date.parse(state.observedAt)) !== date(now)) return "clock-skew";
  // 書き手は cron 1 本だけ。DO のトランザクションではないので、再確認してから書く
  if (await kvGet<State>(env, k)) return "exists";
  await kvPut(env, k, state);
  return "written";
}

export async function history(env: Env, end: string, days: number, now: number) {
  const t = Date.parse(end + "T00:00:00Z");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(end) || !Number.isFinite(t) || date(t) !== end || t > now) {
    throw new RangeError("invalid end date");
  }
  const n = Math.min(30, Math.max(1, Number.isFinite(days) ? Math.floor(days) : 30));
  const keys = Array.from({ length: n }, (_, i) => key(t - (n - 1 - i) * DAY));
  const values = await kvMget<State>(env, keys);
  const states = keys.flatMap((k) => values[k] ? [values[k]] : []);
  return {
    schema: "qaiz.worldfield-history/1", end, days: n, count: states.length,
    missingDates: keys.filter((k) => !values[k]).map((k) => k.slice(PREFIX.length)), states,
    note: "UTC日次・その日の最初の実観測のみ。欠損日は埋めない。lab: python -m qaiz_lab.cli worldfield-sync",
    previousEnd: date(t - n * DAY),
  };
}

export async function current(env: Env) {
  const state = await observe(env);
  const yesterday = await kvGet<State>(env, key(Date.parse(state.observedAt) - DAY)).catch(() => null);
  return {
    ...state,
    change: yesterday ? stateChange(yesterday, state) : null,
    prediction: {
      status: "not-validated", probability: null,
      target: "観測直後の米国セッション (^GSPC) の終値→終値リターン",
      reason: "R003: 実観測が最低 250 取引日たまり、事前登録した単変量検定を通るまで確率を出さない。",
    },
  };
}
