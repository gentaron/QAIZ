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
  /** 一次資料・公式公表予定の参照先 (古い転記データには無い) */
  sourceUrl?: string;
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

/** 表示する経済予定は45日。天文計算は従来の10日を維持し Worker CPU を抑える。 */
export const CALENDAR_DEFAULT_DAYS = 45;
const FOCUS_LIMIT = 5;

export function buildCalendar(now: number, days = CALENDAR_DEFAULT_DAYS, pastDays = 3) {
  const today = new Date(now + JST).toISOString().slice(0, 10);
  const from = new Date(now + JST - pastDays * DAY).toISOString().slice(0, 10);
  const until = new Date(now + JST + days * DAY).toISOString().slice(0, 10);
  const decorate = (e: ScheduleEvent) => {
    const at = eventInstant(e);
    const status = at
      ? Date.parse(at) <= now ? "past" : "upcoming"
      : e.date < today ? "past" : e.date === today ? "today" : "upcoming";
    return { ...e, at, status };
  };
  const all = (cal.events as ScheduleEvent[]).map(decorate)
    .sort((a, b) => (a.date + (a.time ?? "99")).localeCompare(b.date + (b.time ?? "99")));
  const schedule = all.filter((e) => e.date >= from && e.date <= until);
  // 概況専用: API取得時点からちょうど7×24時間先までの実際に未発表のイベント。
  // 7日先の前日までの「今週」ではなくローリング窓。JST日付とUTC時刻を混同しない。
  const weekEnd = now + 7 * DAY;
  const weekEndJst = new Date(weekEnd + JST).toISOString().slice(0, 10);
  const weekAhead = all.filter((e) => {
    if (e.at) {
      const instant = Date.parse(e.at);
      return instant > now && instant <= weekEnd;
    }
    // 発表時刻未確認のイベントは日付だけで判定し、0時に発表したと捏造しない。
    return e.date >= today && e.date <= weekEndJst;
  }).sort((a, b) => {
    const order = (e: (typeof all)[number]) =>
      e.at ? Date.parse(e.at) : Date.parse(`${e.date}T23:59:59+09:00`);
    return order(a) - order(b) || a.title.localeCompare(b.title);
  });
  // 注目予定は表示ウィンドウと独立して探す。次の会合が45日より先でも消さない。
  const nextFocus = all.filter((e) => e.focus && e.status !== "past" && e.date >= today).slice(0, FOCUS_LIMIT);
  const remainingDays = Math.floor(
    (Date.parse(cal.coverageUntil + "T00:00:00Z") - Date.parse(today + "T00:00:00Z")) / DAY
  );
  const sourceAgeDays = Math.floor(
    (Date.parse(today + "T00:00:00Z") - Date.parse(cal.source.transcribedAt + "T00:00:00Z")) / DAY
  );

  return {
    asOf: new Date(now).toISOString(),
    today,
    window: { from, until },
    source: cal.source,
    rules: cal._rules,
    coverage: {
      from: cal.coverageFrom,
      until: cal.coverageUntil,
      /** 選抜登録であり、実際の経済予定をすべて掲載しているわけではない */
      partial: true,
      /** 公表予定は定期的に変わる。期限が迫れば保守が必要 */
      remainingDays,
      sourceAgeDays,
      needsReview: remainingDays <= 60 || sourceAgeDays >= 60,
      incomplete: until > cal.coverageUntil,
    },
    schedule,
    /** 選抜収録済みイベントのローリング7日間。focusタグ付き以外も含める。 */
    weekAhead,
    week: {
      from: today,
      until: weekEndJst,
      asOf: new Date(now).toISOString(),
      focusCount: weekAhead.filter((e) => e.focus).length,
      /** true は窓の後端まで登録が届いていないこと。全件網羅を意味しない。 */
      incomplete: weekEndJst > cal.coverageUntil,
    },
    nextFocus,
    sky: astroEvents(Date.parse(`${from}T00:00:00+09:00`), Math.min(days, 10) + pastDays),
  };
}
