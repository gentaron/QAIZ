import { kvGet, kvMget, kvMput } from "../storage.ts";
import type { Env } from "../types.ts";
import type { DailyPoint, PhysicalEvent, SeriesBatch } from "./sources.ts";

/**
 * 物理データの観測ジャーナル。
 *
 * PIT ジャーナル (src/pit.ts) と同じ規律を、現実世界の観測に当てはめる。
 *
 *   d   … 観測が指す日 (effective_date)
 *   at  … **我々がその値を初めて見た時刻** (= available_at)。後から変えない
 *
 * 公開元が「いつ公開したか」を機械的に返さないデータが多い (PortWatch も NASA POWER も
 * 返さない)。だから公開時刻を推定せず、自分が見た時刻だけを記録する。初回に過去分を
 * まとめて取り込むと、その点の at は取り込んだ時刻になる。つまり **収集を始める前の
 * 履歴は、バックテスト上は「まだ見えていなかった」ものとして扱われる**。これは不便だが
 * 正しい。「たぶん数日遅れで見られたはず」で過去に遡って使うと先読みになる。
 *
 * 値の訂正:
 *   後から同じ日の値が変わって届いたら、**最初の値は残し**、最新の値と訂正時刻を
 *   rev に持つ。AIS 由来の集計は後から増えることがあり、最初に見えていた値と
 *   最終値は別物。検証で使ってよいのは「その時点で見えていた値」のほう。
 */

export const SERIES_PREFIX = "phys:";
export const EVENTS_PREFIX = "physev:";
export const INDEX_KEY = "physidx:v1";

/**
 * 1 系列に残す日数。前年同期比 (364 日前の 7 日間) と過去 52 週の分布に要るのは約 371 日。
 * 余裕を見て 430 日。1 系列 ~17 KB で、1 グループ (最大 90 系列) を読んでも 1.5 MB に収まる。
 * これより長い履歴は Worker には置かず、研究ラボが /api/physical/export から退避する。
 */
export const SERIES_MAX_POINTS = 430;
export const EVENTS_MAX = 300;

/** [日付, 最初に見た値, 最初に見た時刻] または訂正つき [.., 最新の値, 訂正を見た時刻] */
export type StoredPoint =
  | [d: string, v: number | null, at: string]
  | [d: string, v: number | null, at: string, rev: number | null, revAt: string];

export interface StoredSeries {
  id: string;
  points: StoredPoint[];
}

export interface StoredEvent extends PhysicalEvent {
  /** 初めて見た時刻 */
  at: string;
}

export interface PhysicalIndex {
  /** 系列 ID → 概況 */
  series: Record<string, { n: number; first: string; last: string; lastAt: string }>;
  /** 次に回すグループ */
  cursor: number;
  runs: number;
  lastRunAt: string | null;
  /** グループごとの直近の結果 (失敗も残す) */
  groups: Record<string, { at: string; ok: boolean; note: string }>;
}

/** Stable keyset pagination; new series do not invalidate numeric offsets. */
export function physicalExportPage(index: PhysicalIndex, after: string | null, requestedLimit: number) {
  const limit = Number.isFinite(requestedLimit) ? Math.min(10, Math.max(1, Math.floor(requestedLimit))) : 5;
  const all = Object.keys(index.series).sort();
  const remaining = after === null ? all : all.filter((id) => id > after);
  const ids = remaining.slice(0, limit);
  return {
    ids,
    nextAfter: remaining.length > ids.length ? ids[ids.length - 1] : null,
    totalSeries: all.length,
  };
}

export function emptyIndex(): PhysicalIndex {
  return { series: {}, cursor: 0, runs: 0, lastRunAt: null, groups: {} };
}

/** その点について、いま分かっている最新の値 */
export const latestValue = (p: StoredPoint): number | null => (p.length === 5 ? p[3] : p[1]);

/**
 * 系列に点を足す (純粋な計算)。
 *  - 新しい日付: at = now で追加
 *  - 既にある日付で値が同じ: 何もしない
 *  - 既にある日付で値が違う: 最初の値は残し、rev に最新値を入れる
 *  - 既に null (欠測) だった日に値が届いた場合も「訂正」として扱う。
 *    最初に見たときは欠測だった、という事実を消さない
 * @returns 変更があれば新しい系列、無ければ null
 */
export function mergeSeries(
  existing: StoredSeries | undefined,
  batch: SeriesBatch,
  nowIso: string
): StoredSeries | null {
  const map = new Map<string, StoredPoint>((existing?.points ?? []).map((p) => [p[0], p]));
  let changed = false;
  for (const pt of batch.points) {
    const cur = map.get(pt.d);
    if (!cur) {
      map.set(pt.d, [pt.d, pt.v, nowIso]);
      changed = true;
    } else if (latestValue(cur) !== pt.v) {
      // 値が最初の値に戻ったなら rev を外す (最初に見た値が結局正しかった)
      map.set(pt.d, pt.v === cur[1] ? [cur[0], cur[1], cur[2]] : [cur[0], cur[1], cur[2], pt.v, nowIso]);
      changed = true;
    }
  }
  if (!changed) return null;
  const points = [...map.values()].sort((a, b) => a[0].localeCompare(b[0])).slice(-SERIES_MAX_POINTS);
  return { id: batch.id, points };
}

/** イベントを足す。同じ ID は最初に見たものを残す */
export function mergeEvents(
  existing: StoredEvent[] | undefined,
  incoming: PhysicalEvent[],
  nowIso: string
): StoredEvent[] | null {
  const map = new Map<string, StoredEvent>((existing ?? []).map((e) => [e.id, e]));
  let changed = false;
  for (const e of incoming) {
    if (map.has(e.id)) continue;
    map.set(e.id, { ...e, at: nowIso });
    changed = true;
  }
  if (!changed) return null;
  return [...map.values()].sort((a, b) => a.t.localeCompare(b.t)).slice(-EVENTS_MAX);
}

export async function loadIndex(env: Env): Promise<PhysicalIndex> {
  const got = await kvGet<PhysicalIndex>(env, INDEX_KEY).catch(() => null);
  return got && typeof got.series === "object" && got.series !== null ? { ...emptyIndex(), ...got } : emptyIndex();
}

export async function loadSeriesMany(env: Env, ids: string[]): Promise<Record<string, StoredSeries>> {
  const out: Record<string, StoredSeries> = {};
  // mget は 1 回 128 キーまで (DO 側で分割されるが、応答を小さく保つためここでも刻む)
  for (let i = 0; i < ids.length; i += 60) {
    const chunk = ids.slice(i, i + 60);
    const got = await kvMget<StoredSeries>(env, chunk.map((id) => SERIES_PREFIX + id));
    for (const id of chunk) {
      const s = got[SERIES_PREFIX + id];
      if (s && Array.isArray(s.points)) out[id] = s;
    }
  }
  return out;
}

export async function loadEvents(env: Env, source: string): Promise<StoredEvent[]> {
  return (await kvGet<StoredEvent[]>(env, EVENTS_PREFIX + source).catch(() => null)) ?? [];
}

/** 取得した系列をジャーナルへ書く。読むのも書くのも、今回触った系列だけ */
export async function writeBatches(
  env: Env,
  batches: SeriesBatch[],
  index: PhysicalIndex,
  nowIso: string
): Promise<{ written: number; points: number }> {
  if (batches.length === 0) return { written: 0, points: 0 };
  const existing = await loadSeriesMany(env, batches.map((b) => b.id));
  const entries: Record<string, unknown> = {};
  let points = 0;
  for (const b of batches) {
    const merged = mergeSeries(existing[b.id], b, nowIso);
    if (!merged) continue;
    points += merged.points.length - (existing[b.id]?.points.length ?? 0);
    entries[SERIES_PREFIX + b.id] = merged;
    index.series[b.id] = {
      n: merged.points.length,
      first: merged.points[0][0],
      last: merged.points[merged.points.length - 1][0],
      lastAt: nowIso,
    };
  }
  const keys = Object.keys(entries);
  for (let i = 0; i < keys.length; i += 40) {
    await kvMput(env, Object.fromEntries(keys.slice(i, i + 40).map((k) => [k, entries[k]])));
  }
  return { written: keys.length, points };
}

export function toDailyPoints(s: StoredSeries | undefined): DailyPoint[] {
  return (s?.points ?? []).map((p) => ({ d: p[0], v: latestValue(p) }));
}
