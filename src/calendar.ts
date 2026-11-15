import cal from "../configs/event_calendar.json" with { type: "json" };
import { astroEvents } from "./almanac/index.ts";

/**
 * 向こう N 日の予定。
 *
 * 出所は 2 つで、混ぜずに区別して返す:
 *   - schedule: configs/event_calendar.json (手で転記した経済指標・決算・会合)
 *   - sky:      計算で決まる天文イベント (朔望・節気・惑星の留)。相場の予定ではない
 *
 * 登録範囲 (coverageUntil) を超える期間を聞かれたら、その旨を返す。
 * 「予定が無い」と「まだ登録していない」を同じ空配列で返さないため。
 */

export interface ScheduleEvent {
  date: string;
  time: string | null;
  region: string;
  kind: string;
  title: string;
  symbols?: string[];
  focus?: boolean;
  watch?: string[];
}

const JST = 9 * 3600000;
const DAY = 86400000;

/** JST の日付・時刻 → UTC の ISO。時刻不明なら null (日付の 0 時を時刻として捏造しない) */
export function eventInstant(e: Pick<ScheduleEvent, "date" | "time">): string | null {
  if (!e.time) return null;
  const [y, m, d] = e.date.split("-").map(Number);
  const [hh, mm] = e.time.split(":").map(Number);
  // "24:00" (米指標によくある書き方) は翌日 0 時。Date.UTC は繰り上げてくれる
  return new Date(Date.UTC(y, m - 1, d, hh, mm) - JST).toISOString();
}

export function buildCalendar(now: number, days = 10, pastDays = 3) {
  const today = new Date(now + JST).toISOString().slice(0, 10);
  const from = new Date(now + JST - pastDays * DAY).toISOString().slice(0, 10);
  const until = new Date(now + JST + days * DAY).toISOString().slice(0, 10);
  const events = (cal.events as ScheduleEvent[])
    .filter((e) => e.date >= from && e.date <= until)
    .map((e) => {
      const at = eventInstant(e);
      const status = at ? (Date.parse(at) <= now ? "past" : "upcoming") : e.date < today ? "past" : e.date === today ? "today" : "upcoming";
      return { ...e, at, status };
    })
    .sort((a, b) => (a.date + (a.time ?? "99")).localeCompare(b.date + (b.time ?? "99")));

  return {
    asOf: new Date(now).toISOString(),
    today,
    window: { from, until },
    source: cal.source,
    rules: cal._rules,
    coverage: {
      from: cal.coverageFrom,
      until: cal.coverageUntil,
      /** 表示期間のうち、まだ登録していない日があるか */
      incomplete: until > cal.coverageUntil,
    },
    schedule: events,
    sky: astroEvents(Date.parse(`${from}T00:00:00+09:00`), days + pastDays),
  };
}
