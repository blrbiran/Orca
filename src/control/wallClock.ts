import { ControlError } from "./errors.js";

/**
 * A time zone's wall clock, the one place Orca converts between it and instants: calendar periods (usageCalendar.ts) and
 * scheduled checks (checks/cron.ts). Everything goes through Intl, never by adding 86,400,000.
 */
export const hostTimeZone = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone;
export function isTimeZone(name: string): boolean { try { new Intl.DateTimeFormat("en-US", { timeZone: name }); return true; } catch { return false; } }
/** The zone's canonical name ("asia/tokyo" → "Asia/Tokyo"), so one zone is stored, compared and shown one way. */
export const canonicalTimeZone = (name: string): string => new Intl.DateTimeFormat("en-US", { timeZone: name }).resolvedOptions().timeZone;

const formatters = new Map<string, Intl.DateTimeFormat>();
/** A zone the host cannot read is a named refusal, never Intl's RangeError (checks review finding 7). */
export function zoneFormatter(tz: string): Intl.DateTimeFormat {
  let format = formatters.get(tz);
  if (format === undefined) {
    try {
      format = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" });
    } catch { throw new ControlError("check-time-zone-invalid", tz); }
    formatters.set(tz, format);
  }
  return format;
}

export interface CivilDay { y: number; m: number; d: number }
export function wall(t: number, tz: string): CivilDay & { h: number; mi: number; s: number } {
  const p = Object.fromEntries(zoneFormatter(tz).formatToParts(new Date(t)).map((part) => [part.type, part.value]));
  return { y: Number(p.year), m: Number(p.month), d: Number(p.day), h: Number(p.hour), mi: Number(p.minute), s: Number(p.second) };
}
/** The calendar day `by` days after `day`; a day or month past its end rolls over. */
export const shiftDay = (day: CivilDay, by: number): CivilDay => { const t = new Date(Date.UTC(day.y, day.m - 1, day.d + by)); return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate() }; };
/** 0 is Sunday. */
export const weekdayOf = (day: CivilDay): number => new Date(Date.UTC(day.y, day.m - 1, day.d)).getUTCDay();

/** The zone's offset at instant t (whole seconds): its wall clock read as UTC, minus t. */
const offsetAt = (t: number, tz: string): number => { const w = wall(t, tz); return Date.UTC(w.y, w.m - 1, w.d, w.h, w.mi, w.s) - Math.floor(t / 1000) * 1000; };
/** The instant of a wall time in `tz`, or null when that wall time does not exist there (a DST gap). */
export function instantOf(day: CivilDay, h: number, mi: number, tz: string): number | null {
  const asUtc = Date.UTC(day.y, day.m - 1, day.d, h, mi);
  const t = asUtc - offsetAt(asUtc - offsetAt(asUtc, tz), tz);
  const w = wall(t, tz);
  return w.y === day.y && w.m === day.m && w.d === day.d && w.h === h && w.mi === mi ? t : null;
}

/** The first instant of a calendar day: midnight, or the end of the gap on a day whose clocks skip midnight (tester #818). */
export function startOfDay(day: CivilDay, tz: string): number {
  for (let minute = 0; minute < 24 * 60; minute += 1) {
    const t = instantOf(day, Math.floor(minute / 60), minute % 60, tz);
    if (t !== null) return t;
  }
  // A day a zone skipped whole (Samoa, 2011-12-30) starts and ends where the next one starts.
  return startOfDay(shiftDay(day, 1), tz);
}
