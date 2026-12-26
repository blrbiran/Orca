import { ControlError } from "../errors.js";
import { instantOf, shiftDay, startOfDay, wall, weekdayOf, zoneFormatter, type CivilDay } from "../wallClock.js";

/**
 * Checks spec 2026-10-22 §2.2 / §2.4 / §10 ("a small 5-field parser with tests" — no cron package is in the tree): the
 * `schedule{cron}` condition of a scheduled check. Fields: minute hour day-of-month month day-of-week; each `*`, a
 * number, `a-b`, `*`/`a-b` with `/step`, or a comma list of those. Day-of-week 0–7 (0 and 7 are Sunday). As vixie cron:
 * when both day fields are restricted (do not start with `*`) a day matches either; otherwise both. Slots are evaluated
 * in a time zone's wall clock: a wall time that does not exist (a DST gap) is skipped; an ambiguous one (a DST overlap)
 * fires once, at the instant the zone's offset gives first.
 */
export interface CronSpec {
  minutes: number[]; hours: number[]; doms: Set<number>; months: Set<number>; dows: Set<number>;
  domRestricted: boolean; dowRestricted: boolean;
}

const invalid = (expr: string, why: string): ControlError => new ControlError("control-argument-invalid", `cron ${JSON.stringify(expr)}: ${why}`);

function field(expr: string, text: string, name: string, lo: number, hi: number): number[] {
  const values = new Set<number>();
  for (const part of text.split(",")) {
    const m = /^(\*|(\d+)(?:-(\d+))?)(?:\/(\d+))?$/.exec(part);
    if (m === null) throw invalid(expr, `${name} field ${JSON.stringify(text)} unreadable`);
    const from = m[1] === "*" ? lo : Number(m[2]);
    const to = m[1] === "*" ? hi : m[3] !== undefined ? Number(m[3]) : m[4] !== undefined ? hi : from;
    const step = m[4] === undefined ? 1 : Number(m[4]);
    if (from < lo || to > hi || from > to) throw invalid(expr, `${name} ${part} outside ${lo}-${hi}`);
    if (step < 1) throw invalid(expr, `${name} step must be >= 1`);
    for (let v = from; v <= to; v += step) values.add(v);
  }
  return [...values].sort((a, b) => a - b);
}

export function parseCron(expr: string): CronSpec {
  const parts = expr.trim().split(/\s+/);
  if (parts.length !== 5 || parts[0] === "") throw invalid(expr, "needs 5 fields: minute hour day-of-month month day-of-week");
  const [mi, h, dom, mon, dow] = parts as [string, string, string, string, string];
  return {
    minutes: field(expr, mi, "minute", 0, 59),
    hours: field(expr, h, "hour", 0, 23),
    doms: new Set(field(expr, dom, "day-of-month", 1, 31)),
    months: new Set(field(expr, mon, "month", 1, 12)),
    dows: new Set(field(expr, dow, "day-of-week", 0, 7).map((d) => d % 7)),
    domRestricted: !dom.startsWith("*"),
    dowRestricted: !dow.startsWith("*"),
  };
}

/** More than one minute value can fire twice inside one hour; one minute value fires at most once an hour. */
export const cronTooFrequent = (spec: CronSpec): boolean => spec.minutes.length > 1;

/** The write-time check of a schedule: the cron parses, fires at most hourly, and the zone it is read in exists. */
export function validateSchedule(cron: string, tz: string): CronSpec {
  const spec = parseCron(cron);
  if (cronTooFrequent(spec)) throw new ControlError("check-schedule-too-frequent", cron);
  zoneFormatter(tz);
  return spec;
}
const DAY_CAP = 3000; // ~8 years of days: enough for a "29 Feb on a Monday" cron to be found or given up on.

function dayMatches(spec: CronSpec, day: CivilDay): boolean {
  if (!spec.months.has(day.m)) return false;
  const dom = spec.doms.has(day.d);
  const dow = spec.dows.has(weekdayOf(day));
  return spec.domRestricted && spec.dowRestricted ? dom || dow : dom && dow;
}
/** The day's slots, ascending. */
function slotsOn(spec: CronSpec, day: CivilDay, tz: string): number[] {
  if (!dayMatches(spec, day)) return [];
  const out: number[] = [];
  for (const h of spec.hours) for (const mi of spec.minutes) {
    const t = instantOf(day, h, mi, tz);
    if (t !== null) out.push(t);
  }
  return out.sort((a, b) => a - b);
}

export const CRON_SLOT_LIMIT = 10_000;

/**
 * Slots s with afterExclusive < s <= toInclusive, ascending, at most CRON_SLOT_LIMIT. The walk ends at the bound's own
 * day, never at DAY_CAP: a range longer than DAY_CAP days still yields every slot in it (checks review finding 7).
 */
export function cronSlotsBetween(spec: CronSpec, tz: string, afterExclusive: number, toInclusive: number): number[] {
  const out: number[] = [];
  if (toInclusive <= afterExclusive) return out;
  const last = wall(toInclusive, tz);
  // A day starts one wall day before the bound's local date: an instant's local date can trail its UTC date.
  for (let day = shiftDay(wall(afterExclusive, tz), -1); ; day = shiftDay(day, 1)) {
    for (const s of slotsOn(spec, day, tz)) {
      if (s > afterExclusive && s <= toInclusive) { out.push(s); if (out.length === CRON_SLOT_LIMIT) return out; }
    }
    if (day.y > last.y || (day.y === last.y && (day.m > last.m || (day.m === last.m && day.d > last.d)))) break;
  }
  return out;
}

/** The newest slot s with afterExclusive < s <= now, or null (missed slots collapse to this one). */
export function latestSlot(spec: CronSpec, tz: string, afterExclusive: number, now: number): number | null {
  for (let day = shiftDay(wall(now, tz), 1), n = 0; n < DAY_CAP; day = shiftDay(day, -1), n += 1) {
    const slots = slotsOn(spec, day, tz).filter((s) => s > afterExclusive && s <= now);
    if (slots.length > 0) return slots[slots.length - 1]!;
    const dayStart = startOfDay(day, tz);
    if (dayStart <= afterExclusive - 36 * 3_600_000) return null;
  }
  return null;
}

/** The next n slots after `from` (exclusive), ascending. */
export function nextSlots(spec: CronSpec, tz: string, from: number, n: number): number[] {
  const out: number[] = [];
  for (let day = shiftDay(wall(from, tz), -1), k = 0; k < DAY_CAP && out.length < n; day = shiftDay(day, 1), k += 1) {
    for (const s of slotsOn(spec, day, tz)) if (s > from && out.length < n) out.push(s);
  }
  return out;
}
