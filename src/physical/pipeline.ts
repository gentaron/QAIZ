import { kvGetLarge, kvPut, kvPutLarge, loadMeta, loadOutlook } from "../storage.ts";
import type { Env } from "../types.ts";
import { collectFluctuations, FLUCTUATION_METRICS, FLUCTUATION_SOURCES } from "./fluctuations.ts";
import { buildBoard, compareItems } from "./board.ts";
import type { PhysicalBoard } from "./board.ts";
import { CHOKEPOINTS, PORTS, SOLAR_SITES } from "./catalog.ts";
import {
  CHOKEPOINT_METRICS, PORTWATCH_MAX_ROWS, PORT_METRICS, POWER_PARAMS,
  fetchGdacs, fetchKp, fetchPortWatch, fetchPower, fetchUsgs,
} from "./sources.ts";
import type { SeriesBatch } from "./sources.ts";
import {
  EVENTS_PREFIX, INDEX_KEY, SERIES_MAX_POINTS, loadEvents, loadIndex, loadSeriesMany, mergeEvents,
  toDailyPoints, writeBatches,
} from "./store.ts";
import type { PhysicalIndex } from "./store.ts";

/**
 * 物理データの収集パイプライン。
 *
 * 金融データのパイプライン (src/pipeline.ts) とは **別の cron** で動かす。
 * 理由は 2 つ:
 *  - あちらは 1 実行のサブリクエスト予算を使い切っている。同じ実行に足すと、
 *    物理データ源の遅延や障害が価格の収集まで止める。
 *  - cron の発火ごとにサブリクエストの上限は別勘定なので、分ければ無料枠のまま足せる。
 *
 * 1 回の実行では 1 グループだけ回す (巡回)。3 時間ごとの cron で、各グループは
 * おおむね 15 時間に 1 回 (5 グループ巡回)。元のデータが日次で数日遅れなので、これ以上の頻度に意味は無い。
 *
 * 失敗の扱い: あるデータ源が落ちても、他の系列とボードは壊さない。失敗は
 * index.groups に理由つきで残し、/api/physical/status から見える。
 */

export const PHYSICAL_GROUPS = ["chokepoints", "ports", "solar", "events", "fluctuations"] as const;
export type PhysicalGroup = (typeof PHYSICAL_GROUPS)[number];

const BOARD_KEY = "physboard:v1";
const DAY = 86_400_000;
const isoDay = (t: number) => new Date(t).toISOString().slice(0, 10);

/**
 * 1 回の実行で、過去へ遡って取るページ数の上限 (1 ページ = 1 サブリクエスト)。
 * 港の層は 590 万行あり、過去へ遡る問い合わせは 1 ページ 20 秒ほどかかる (実測)。
 * 1 回に欲張ると実行時間が延びるので、少しずつ遡る。
 */
const BACKFILL_PAGES: Record<string, number> = { "pw.chk": 5, "pw.port": 2 };

function labelError(e: unknown): string {
  const raw = e instanceof Error ? `${e.name}: ${e.message}` : "unknown error";
  return raw.replace(/\s+/g, " ").slice(0, 160);
}

/**
 * PortWatch の 1 層を取る: 直近ぶん + 足りなければ過去へ遡る。
 * 遡って取った点も at は今の時刻で記録される (収集前の履歴を「見えていた」ことにしない)。
 */
async function collectPortWatch(
  layer: "Daily_Chokepoints_Data" | "Daily_Ports_Data",
  prefix: string,
  ids: string[],
  metrics: readonly string[],
  index: PhysicalIndex,
  nowMs: number
): Promise<{ batches: SeriesBatch[]; note: string }> {
  // 直近: 行数が 1 回の上限を超えない日数にする
  const recentDays = Math.max(7, Math.floor((PORTWATCH_MAX_ROWS * 0.9) / ids.length));
  const recent = await fetchPortWatch(
    { layer, ids, metrics, from: isoDay(nowMs - Math.min(recentDays, 30) * DAY) },
    prefix
  );
  const batches = [...recent.series];
  let note = `直近 ${recent.rows} 行`;
  if (recent.rows >= PORTWATCH_MAX_ROWS) note += " (上限に達した。欠けた日がありうる)";

  // 遡り: 目標は SERIES_MAX_POINTS 日ぶん
  const probe = `${prefix}.${ids[0]}.${metrics[0]}`;
  const target = isoDay(nowMs - (SERIES_MAX_POINTS - 10) * DAY);
  let before = index.series[probe]?.first ?? recent.oldest;
  let pages = 0;
  while (before && before > target && pages < (BACKFILL_PAGES[prefix] ?? 2)) {
    // 遡りの失敗で、取れている直近ぶんまで捨てない (次の実行で続きから遡る)
    let older: Awaited<ReturnType<typeof fetchPortWatch>>;
    try {
      older = await fetchPortWatch({ layer, ids, metrics, before, newestFirst: true }, prefix);
    } catch (e) {
      note += ` / 遡り失敗: ${labelError(e)}`;
      break;
    }
    pages++;
    if (older.rows === 0 || !older.oldest || older.oldest >= before) break;
    batches.push(...older.series);
    before = older.oldest;
  }
  if (pages > 0) note += ` / 過去 ${pages} ページ (${before} まで)`;
  return { batches: mergeBatches(batches), note };
}

/** 同じ系列 ID のバッチを 1 つにまとめる */
function mergeBatches(batches: SeriesBatch[]): SeriesBatch[] {
  const map = new Map<string, Map<string, number | null>>();
  for (const b of batches) {
    const m = map.get(b.id) ?? new Map<string, number | null>();
    for (const p of b.points) m.set(p.d, p.v);
    map.set(b.id, m);
  }
  return [...map.entries()].map(([id, m]) => ({
    id,
    points: [...m.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([d, v]) => ({ d, v })),
  }));
}

async function collectSolar(index: PhysicalIndex, nowMs: number): Promise<{ batches: SeriesBatch[]; note: string }> {
  const batches: SeriesBatch[] = [];
  const failed: string[] = [];
  for (const s of SOLAR_SITES) {
    // 初回は前年同期と比べられるだけの履歴を 1 回で取る (実測: 800 日ぶんで 43 KB)。
    // 2 回目以降は、遅れて届く値 (日射は 9 日ほど遅れる) を拾える幅だけ取り直す。
    const have = index.series[`power.${s.id}.${POWER_PARAMS[0]}`];
    const start = isoDay(nowMs - (have && have.n > 400 ? 45 : SERIES_MAX_POINTS - 5) * DAY);
    try {
      batches.push(...(await fetchPower(s.id, s.lat, s.lon, start, isoDay(nowMs))));
    } catch (e) {
      failed.push(`${s.id}: ${labelError(e)}`);
    }
  }
  if (batches.length === 0 && failed.length > 0) throw new Error(failed[0]);
  // 末尾の欠測 (まだ公開されていない日) は記録しない。記録すると「最初に見たときは欠測」が
  // 全部の日に付き、後から届く値がすべて「訂正」に見える。
  const trimmed = batches.map((b) => {
    let end = b.points.length;
    while (end > 0 && b.points[end - 1].v === null) end--;
    return { id: b.id, points: b.points.slice(0, end) };
  });
  return {
    batches: trimmed,
    note: `${SOLAR_SITES.length - failed.length}/${SOLAR_SITES.length} 地点` + (failed.length ? ` / 失敗: ${failed.join("; ")}` : ""),
  };
}

async function collectEvents(env: Env, nowMs: number, nowIso: string): Promise<{ batches: SeriesBatch[]; note: string }> {
  const notes: string[] = [];
  const batches: SeriesBatch[] = [];
  const tasks: [string, () => Promise<void>][] = [
    ["usgs", async () => {
      const got = await fetchUsgs(isoDay(nowMs - 30 * DAY), 6);
      const merged = mergeEvents(await loadEvents(env, "usgs"), got, nowIso);
      if (merged) await kvPut(env, EVENTS_PREFIX + "usgs", merged);
      notes.push(`usgs ${got.length} 件`);
    }],
    ["gdacs", async () => {
      const got = await fetchGdacs(isoDay(nowMs - 45 * DAY), isoDay(nowMs));
      const merged = mergeEvents(await loadEvents(env, "gdacs"), got, nowIso);
      if (merged) await kvPut(env, EVENTS_PREFIX + "gdacs", merged);
      notes.push(`gdacs ${got.length} 件`);
    }],
    ["kp", async () => {
      const kp = await fetchKp();
      // 今日 (UTC) はまだ終わっていない。途中までの最大値を「その日の値」として固定しない
      const today = isoDay(nowMs);
      batches.push({ id: kp.id, points: kp.points.filter((p) => p.d < today) });
      notes.push(`kp ${kp.points.length} 日`);
    }],
  ];
  let ok = 0;
  for (const [name, run] of tasks) {
    try {
      await run();
      ok++;
    } catch (e) {
      notes.push(`${name} 失敗: ${labelError(e)}`);
    }
  }
  if (ok === 0) throw new Error(notes.join(" / "));
  return { batches, note: notes.join(" / ") };
}

/** グループが受け持つ系列 ID と、ボード上のデータ源 ID */
export function groupSeries(group: PhysicalGroup): { ids: string[]; sources: string[] } {
  switch (group) {
    case "chokepoints":
      return {
        ids: CHOKEPOINTS.flatMap((c) => CHOKEPOINT_METRICS.map((m) => `pw.chk.${c.id}.${m}`)),
        sources: ["portwatch-chokepoints"],
      };
    case "ports":
      return {
        ids: PORTS.flatMap((p) => PORT_METRICS.map((m) => `pw.port.${p.id}.${m}`)),
        sources: ["portwatch-ports"],
      };
    case "solar":
      return {
        ids: SOLAR_SITES.flatMap((s) => ["ALLSKY_SFC_SW_DWN", "CLRSKY_SFC_SW_DWN"].map((m) => `power.${s.id}.${m}`)),
        sources: ["nasa-power"],
      };
    case "fluctuations":
      return { ids: FLUCTUATION_METRICS.map(m=>m.id), sources: FLUCTUATION_SOURCES.map(s=>s.id) };
    case "events":
      return { ids: ["swpc.kp.daily_max"], sources: ["swpc-kp"] };
  }
}

/**
 * ボードを作り直す。読むのは **今回回したグループの系列だけ**。他のグループの項目は
 * 前回のボードから引き継ぐ (全系列を毎回読むと数 MB になり、無料枠の CPU を食う)。
 * 引き継いだ項目の lagDays は前回計算時点のままなので、今日の日付で数え直す。
 */
export async function rebuildBoard(env: Env, group: PhysicalGroup, nowMs: number): Promise<PhysicalBoard> {
  const g = groupSeries(group);
  const stored = await loadSeriesMany(env, g.ids);
  const series = Object.fromEntries(Object.entries(stored).map(([id, s]) => [id, toDailyPoints(s)]));
  const events = [...(await loadEvents(env, "usgs")), ...(await loadEvents(env, "gdacs"))];
  const meta = await loadMeta(env).catch(() => null);
  const outlook = await loadOutlook(env).catch(() => null);
  const fresh = buildBoard(series, events, { sectors: meta?.sectors ?? [], outlook }, nowMs);

  const prev = await loadBoard(env).catch(() => null);
  const kept = (prev?.items ?? [])
    .filter((i) => !g.sources.includes(i.source))
    .map((i) => ({
      ...i,
      feature: {
        ...i.feature,
        lagDays: i.feature.lastDate
          ? Math.max(0, Math.floor((nowMs - Date.parse(`${i.feature.lastDate}T00:00:00Z`)) / DAY))
          : null,
      },
    }));
  const items = [...fresh.items.filter((i) => g.sources.includes(i.source)), ...kept].sort(compareItems);
  const lasts = items.map((i) => i.feature.lastDate).filter((d): d is string => !!d).sort();
  const board: PhysicalBoard = {
    ...fresh,
    items,
    coverage: {
      series: items.length,
      withYoy: items.filter((i) => i.feature.yoy !== null).length,
      withBaseline: items.filter((i) => i.historical != null).length,
      oldest: lasts[0] ?? null,
      newest: lasts[lasts.length - 1] ?? null,
    },
  };
  // 対応表の説明文を項目ごとに持つので 128 KiB を超えうる。分割保存する
  await kvPutLarge(env, BOARD_KEY, board);
  return board;
}

export async function loadBoard(env: Env): Promise<PhysicalBoard | null> {
  return kvGetLarge<PhysicalBoard>(env, BOARD_KEY);
}

export interface PhysicalRunResult {
  group: PhysicalGroup;
  ok: boolean;
  note: string;
  seriesWritten: number;
  elapsedMs: number;
}

export async function runPhysical(
  env: Env,
  opts: { group?: PhysicalGroup; now?: number } = {}
): Promise<PhysicalRunResult> {
  const nowMs = opts.now ?? Date.now();
  // 観測時刻は分まで (秒以下は系列の保存量を増やすだけ)
  const nowIso = `${new Date(nowMs).toISOString().slice(0, 16)}Z`;
  const started = Date.now();
  const index = await loadIndex(env);
  const group = opts.group ?? PHYSICAL_GROUPS[index.cursor % PHYSICAL_GROUPS.length];

  let ok = true;
  let note = "";
  let seriesWritten = 0;
  try {
    const res =
      group === "chokepoints"
        ? await collectPortWatch("Daily_Chokepoints_Data", "pw.chk", CHOKEPOINTS.map((c) => c.id), CHOKEPOINT_METRICS, index, nowMs)
        : group === "ports"
          ? await collectPortWatch("Daily_Ports_Data", "pw.port", PORTS.map((p) => p.id), PORT_METRICS, index, nowMs)
          : group === "solar"
            ? await collectSolar(index, nowMs)
            : group === "events"
              ? await collectEvents(env, nowMs, nowIso)
              : await collectFluctuations(env, index);
    // The new providers are fetched after run start. Never backdate first availability.
    const writeAt = group === "fluctuations" ? new Date().toISOString() : nowIso;
    const w = await writeBatches(env, res.batches, index, writeAt);
    seriesWritten = w.written;
    note = `${res.note} / 更新 ${w.written} 系列`;
  } catch (e) {
    ok = false;
    note = labelError(e);
  }

  index.groups[group] = { at: nowIso, ok, note };
  if (opts.group === undefined) index.cursor = (index.cursor + 1) % PHYSICAL_GROUPS.length;
  index.runs++;
  index.lastRunAt = nowIso;
  await kvPut(env, INDEX_KEY, index);

  // ボードは毎回作り直す (取得に失敗した回も、手元の観測で作れる)
  await rebuildBoard(env, group, nowMs).catch(() => null);
  return { group, ok, note, seriesWritten, elapsedMs: Date.now() - started };
}
