/**
 * Human text for a body no row formats more specifically: scalars as `key: value`, lists one line per item.
 * Tester #731: a nested value whose JSON fits COMPACT_MAX characters stays one line; a longer one -- an object, a list,
 * or a list's item -- is laid out as an indented block, at any depth. The text view cuts nothing, so it never needs to
 * say that --json has more. `omit` names keys the caller already renders on its own lines (no second copy).
 * Tester #738: a millisecond epoch under a time-named key reads as ISO 8601.
 */
export function text(body: unknown, indent = "", omit: ReadonlySet<string> = new Set()): string {
  if (body === null || typeof body !== "object") return `${indent}${String(body)}`;
  if (Array.isArray(body)) return body.length === 0 ? `${indent}(none)` : body.map((item) => item !== null && typeof item === "object" && !fits(item)
    ? `${indent}-\n${text(item, `${indent}    `)}`
    : `${indent}- ${JSON.stringify(item) ?? String(item)}`).join("\n");
  const lines: string[] = [];
  for (const [key, value] of Object.entries(body)) {
    // Issue #140: an absent field is left out, not printed as `key: undefined` (plan show without --version).
    if (value === undefined || omit.has(key)) continue;
    if (value === null || typeof value !== "object") lines.push(`${indent}${key}: ${scalarText(key, value)}`);
    else if (Array.isArray(value)) lines.push(`${indent}${key}: ${value.length === 0 ? "(none)" : ""}`, ...(value.length === 0 ? [] : [text(value, `${indent}  `)]));
    else if (fits(value)) lines.push(`${indent}${key}: ${JSON.stringify(value)}`);
    else lines.push(`${indent}${key}:`, text(value, `${indent}  `));
  }
  return lines.length === 0 ? `${indent}(empty)` : lines.join("\n");
}

const COMPACT_MAX = 160;
const TIME_KEY = /(?:^at|^now|At|Time)$/;
/** Tester #738: the one way human text prints a time -- a millisecond epoch as ISO 8601 (UTC), never the bare number. */
export const isoTime = (ms: number): string => new Date(ms).toISOString();
/** A millisecond epoch between 2001 and 2286 under a time-named key, as ISO 8601; anything else unchanged. */
export function scalarText(key: string, value: unknown): string {
  if (typeof value === "number" && Number.isSafeInteger(value) && value >= 1e12 && value < 1e13 && TIME_KEY.test(key)) return isoTime(value);
  return String(value);
}

const fits = (value: unknown): boolean => (JSON.stringify(value) ?? "").length <= COMPACT_MAX;

/** The trailing line a summary prints when compact() cut any of its values (Tester #731). */
export const CUT_HINT = "(some values are cut; --json shows them whole)";
/** One line of JSON, cut at `max` characters with `…`; a cut sets `cut.any` so the caller can print CUT_HINT once. */
export function compact(value: unknown, max = COMPACT_MAX, cut?: { any: boolean }): string {
  const json = JSON.stringify(value) ?? String(value);
  if (json.length <= max) return json;
  if (cut !== undefined) cut.any = true;
  return `${json.slice(0, max - 1)}…`;
}

export const field = (body: unknown, key: string): unknown => (body !== null && typeof body === "object" ? (body as Record<string, unknown>)[key] : undefined);
