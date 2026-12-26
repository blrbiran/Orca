import type { ControlStore } from "./store.js";
import { shiftDay, startOfDay, wall, weekdayOf } from "./wallClock.js";

export interface UsageCalendar { timeZone: string; weekStart: number }
export const hostTimeZone = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone;
export function isTimeZone(name: string): boolean { try { new Intl.DateTimeFormat("en-US", { timeZone: name }); return true; } catch { return false; } }
/** The zone's canonical name ("asia/tokyo" → "Asia/Tokyo"), so one zone is stored, compared and shown one way. */
export const canonicalTimeZone = (name: string): string => new Intl.DateTimeFormat("en-US", { timeZone: name }).resolvedOptions().timeZone;

export function readUsageCalendar(store: ControlStore): UsageCalendar {
  const row = store.db.prepare("SELECT time_zone,week_start FROM usage_calendar WHERE singleton=1").get();
  return row ? { timeZone: String(row.time_zone), weekStart: Number(row.week_start) } : { timeZone: hostTimeZone(), weekStart: 1 };
}

export function periodBounds(period: "day" | "week" | "month", at: number, calendar: UsageCalendar): { from: number; to: number } {
  const tz = calendar.timeZone, today = wall(at, tz);
  if (period === "month") return { from: startOfDay({ ...today, d: 1 }, tz), to: startOfDay(shiftDay({ y: today.y, m: today.m + 1, d: 1 }, 0), tz) };
  const back = period === "week" ? (weekdayOf(today) - calendar.weekStart + 7) % 7 : 0;
  const start = shiftDay(today, -back);
  return { from: startOfDay(start, tz), to: startOfDay(shiftDay(start, period === "week" ? 7 : 1), tz) };
}
