import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { buildCalendar } from "../src/calendar.ts";

// Execute the real overview rendering function without a browser or external HTTP.
// Existing static syntax tests alone cannot catch wiring to the wrong API field.
const html = readFileSync("legacy/public/index.html", "utf8");
const start = html.indexOf("function panelSchedule(");
const end = html.indexOf("\nfunction panelSocial(", start);
assert.ok(start > 0 && end > start, "calendar renderer missing from HTML");
const js = html.slice(start, end);
const renderCalendar = runInNewContext(js + "\npanelSchedule", {
  esc: (value: unknown) => String(value ?? ""),
  dateLabel: (date: string) => date,
  KIND_JA: { indicator: "指標", earnings: "決算", "central-bank": "中銀", event: "会議", market: "市場" },
  REGION_FLAG: { US: "US", JP: "JP", DE: "DE" },
}) as (calendar: ReturnType<typeof buildCalendar>, compact: boolean) => string;

test("overview renders ALL week events, flags focus and excludes next week", () => {
  const c = buildCalendar(Date.parse("2026-11-17T00:00:00Z"), 1);
  const view = renderCalendar(c, true);
  assert.match(view, /今後7日間の注目予定/);
  assert.match(view, /2026-11-20/);
  assert.match(view, /全国消費者物価指数/);
  assert.match(view, /注目/);
  assert.doesNotMatch(view, /2026-11-25/);
  assert.doesNotMatch(view, /米 10月 個人所得・個人消費支出/);
  assert.match(view, /公表元の日程を確認/);
});

test("overview rolls into Nov 25 as it becomes one week away", () => {
  const c = buildCalendar(Date.parse("2026-11-19T00:00:00Z"), 1);
  const view = renderCalendar(c, true);
  assert.match(view, /2026-11-25/);
  assert.match(view, /GDP/);
  assert.match(view, /PCE/);
  assert.doesNotMatch(view, /2026-11-17/);
});

test("overview never says there are no scheduled events merely because focus is absent", () => {
  const c = buildCalendar(Date.parse("2026-11-17T00:00:00Z"), 1);
  const noFocus = { ...c, weekAhead: c.weekAhead.map((e) => ({ ...e, focus: false })) };
  const view = renderCalendar(noFocus, true);
  assert.match(view, /注目0件/);
  assert.match(view, /独 11月 ZEW/);
  assert.doesNotMatch(view, /今後7日間に登録されたイベントはありません/);
});
