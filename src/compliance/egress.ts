import { OBSERVATION_FEED } from "../public/observation-feed.ts";
import { CDP, FEATURE } from "../pay/pass.ts";
import { activeRegistry, collectableHosts, featureCleared } from "./rights.ts";
import type { RightsRegistry } from "./rights.ts";

/**
 * 外向き通信の関門。Worker の globalThis.fetch を包み、取得が許諾された出所のホスト以外への
 * 要求を、ネットワークに出す前に止める。
 *
 * 個々の取得コード (Yahoo・RSS・物理データ・Undercurrent・フロンティア) にそれぞれ
 * 止める仕組みを入れると、1 か所の書き忘れで漏れる。出口を 1 つにしておけば、新しい
 * データ源を誰かが足しても、台帳で許諾するまで 1 本も外に出ない。
 *
 * Durable Object のスタブ (stub.fetch) と静的アセット (env.ASSETS.fetch) は
 * globalThis.fetch を通らないので影響しない。
 */

export class EgressBlockedError extends Error {
  readonly host: string;
  constructor(host: string) {
    super(`egress blocked: ${host} は権利台帳 (configs/data_rights.json) で取得が許諾されていない`);
    this.name = "EgressBlockedError";
    this.host = host;
  }
}

/** 止めた要求の内部記録 (公開しない) */
export const BLOCKED_LOG: { host: string; at: string }[] = [];
const LOG_MAX = 50;

function hostOf(input: RequestInfo | URL): string | null {
  try {
    const u = input instanceof Request ? new URL(input.url) : new URL(String(input));
    return u.protocol === "https:" && !u.username && !u.password && !u.port ? u.hostname.toLowerCase() : null;
  } catch {
    return null;
  }
}

export function guardFetch(inner: typeof fetch, reg: RightsRegistry = activeRegistry()): typeof fetch {
  const allowed = collectableHosts(reg);
  const guarded = async (input: RequestInfo | URL, init?: RequestInit) => {
    const target = input instanceof Request ? input.url : String(input);
    const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
    // First-party editorial relay: one public GET, with no forwarded cookies or caller headers.
    const editorial = target === OBSERVATION_FEED && method === "GET";
    const host = hostOf(input);
    // 回数券の決済。販売が確認済みのときだけ、この 2 つの URL への POST を通す
    const payment = method === "POST" && (target === `${CDP}/verify` || target === `${CDP}/settle`) && featureCleared(reg, FEATURE);
    if (!host || (!editorial && !payment && !allowed.has(host))) {
      const h = host ?? "(不明な URL)";
      BLOCKED_LOG.push({ host: h, at: new Date().toISOString() });
      if (BLOCKED_LOG.length > LOG_MAX) BLOCKED_LOG.splice(0, BLOCKED_LOG.length - LOG_MAX);
      return Promise.reject(new EgressBlockedError(h));
    }
    const response = editorial
      ? await inner(OBSERVATION_FEED, {
        method: "GET", headers: { Accept: "application/json" },
        signal: init?.signal, redirect: "manual",
      })
      : await inner(input, { ...init, redirect: "manual" });
    if (String(response.type) === "opaqueredirect" || [301, 302, 303, 307, 308].includes(response.status)) {
      throw new EgressBlockedError("redirect");
    }
    return response;
  };
  (guarded as unknown as { __qaizEgressGuard: true }).__qaizEgressGuard = true;
  return guarded as typeof fetch;
}

/** globalThis.fetch を関門つきに差し替える。何度呼んでも二重には包まない */
export function installEgressGuard(reg: RightsRegistry = activeRegistry()): void {
  const g = globalThis as unknown as { fetch: typeof fetch & { __qaizEgressGuard?: true } };
  if (g.fetch.__qaizEgressGuard) return;
  g.fetch = guardFetch(g.fetch.bind(globalThis), reg);
}
