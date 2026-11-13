import { kvGet, kvPut } from "./storage.ts";
import type { Env } from "./types.ts";

/**
 * 手動更新 (POST /api/refresh) と初回生成の保護。
 *
 * パイプライン 1 回は外部フェッチ最大 44 本・DO 書き込み ~150 行を使う。
 * 認証なしで誰でも叩けると、第三者の連打だけで無料枠 (リクエスト数・
 * サブリクエスト・DO 書き込み行数) を使い切り、cron の定期更新まで止まる。
 *
 *  - 認証: `REFRESH_TOKEN` (wrangler secret) と一致する Bearer トークンが要る。
 *    **未設定なら手動更新は無効** (cron は影響を受けない)。既定を「開いている」に
 *    しないのは、設定し忘れが一番起きやすい失敗だから。
 *  - 重複排除: 直近の実行開始から RUN_MIN_INTERVAL_MS 以内は実行しない。
 *    DO の読み書きは 2 回に分かれるので厳密な排他ではないが、連打は止まる。
 */

const LOCK_KEY = "lock:pipeline";
export const RUN_MIN_INTERVAL_MS = 60_000;

export type RefreshAuth =
  | { ok: true }
  | { ok: false; status: 401 | 403; error: string };

/** 長さの違いと一致位置が時間に漏れない比較 */
export function constantTimeEqual(a: string, b: string): boolean {
  const ea = new TextEncoder().encode(a);
  const eb = new TextEncoder().encode(b);
  let diff = ea.length ^ eb.length;
  const n = Math.max(ea.length, eb.length);
  for (let i = 0; i < n; i++) diff |= (ea[i] ?? 0) ^ (eb[i] ?? 0);
  return diff === 0;
}

export function authorizeRefresh(request: Request, env: Pick<Env, "REFRESH_TOKEN">): RefreshAuth {
  const token = (env.REFRESH_TOKEN ?? "").trim();
  if (token.length < 16) {
    return {
      ok: false,
      status: 403,
      error:
        "手動更新は無効。有効にするには 16 文字以上の REFRESH_TOKEN を " +
        "`wrangler secret put REFRESH_TOKEN` で設定する (定期更新は cron が行う)。",
    };
  }
  const header = request.headers.get("Authorization") ?? "";
  const m = /^Bearer\s+(.+)$/i.exec(header);
  if (!m || !constantTimeEqual(m[1].trim(), token)) {
    return { ok: false, status: 401, error: "Authorization: Bearer <REFRESH_TOKEN> が必要" };
  }
  return { ok: true };
}

/**
 * 実行枠を取る。取れたら true。直近に誰かが始めていれば false と、
 * あと何秒待てばよいかを返す。
 */
export async function acquireRunSlot(
  env: Env,
  now: number = Date.now(),
  minIntervalMs: number = RUN_MIN_INTERVAL_MS
): Promise<{ acquired: boolean; retryAfterSec: number }> {
  const last = await kvGet<{ startedAt: number }>(env, LOCK_KEY).catch(() => null);
  if (last && typeof last.startedAt === "number") {
    const elapsed = now - last.startedAt;
    if (elapsed >= 0 && elapsed < minIntervalMs) {
      return { acquired: false, retryAfterSec: Math.ceil((minIntervalMs - elapsed) / 1000) };
    }
  }
  await kvPut(env, LOCK_KEY, { startedAt: now });
  return { acquired: true, retryAfterSec: 0 };
}
