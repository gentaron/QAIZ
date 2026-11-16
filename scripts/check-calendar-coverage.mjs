/**
 * QAIZ economic calendar health check.
 * No network access. Does not invent or modify event dates.
 * Prints one JSON object so GitHub Actions can create a review issue.
 */
import { readFileSync } from "node:fs";

const calendar = JSON.parse(readFileSync("configs/event_calendar.json", "utf8"));
const nowArg = process.argv.find((v) => v.startsWith("--now="));
const now = nowArg ? new Date(nowArg.slice(6)) : new Date();
if (!Number.isFinite(now.getTime())) throw new Error("Invalid --now");
const DAY = 86400000;
const today = new Date(now.getTime() + 9 * 3600000).toISOString().slice(0, 10);
const daysBetween = (from, to) => Math.round((Date.parse(to + "T00:00:00Z") - Date.parse(from + "T00:00:00Z")) / DAY);
const coverageDays = daysBetween(today, calendar.coverageUntil);
const sourceAgeDays = daysBetween(calendar.source.transcribedAt, today);
const focus = calendar.events.filter((e) => e.focus && e.date >= today).sort((a,b)=>a.date.localeCompare(b.date));
const nextFocus = focus[0]?.date ?? null;
const nextFocusDays = nextFocus ? daysBetween(today, nextFocus) : null;
const reasons = [];
if (coverageDays <= 90) reasons.push("Registration horizon ends in " + coverageDays + " days");
if (sourceAgeDays >= 60) reasons.push("Official release dates have not been reviewed in " + sourceAgeDays + " days");
if (nextFocusDays === null || nextFocusDays > 35) reasons.push("No focused event in the next 35 days");
process.stdout.write(JSON.stringify({
  needsUpdate: reasons.length > 0, reasons, today,
  sourceReviewed: calendar.source.transcribedAt,
  coverageUntil: calendar.coverageUntil, coverageDays,
  nextFocus, nextFocusDays, focusEventsRemaining: focus.length,
}) + "\n");
