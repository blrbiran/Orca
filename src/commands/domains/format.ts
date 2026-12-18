/**
 * Human text for a body no row formats more specifically: scalars as `key: value`, lists one line per item.
 * Tester #731: a nested value whose JSON fits COMPACT_MAX characters stays one line; a longer one is laid out as an
 * indented block (to TEXT_DEPTH levels) instead of being cut at 160 characters, so a show command's main fields read
 * whole. Only past that depth is a value cut, and then one closing line says --json has it whole. `omit` names keys the
 * caller already renders on its own lines (no second copy). Tester #738: a millisecond epoch under a time-named key
 * reads as ISO 8601.
 */
export function text(body: unknown, indent = "", omit: ReadonlySet<string> = new Set()): string {
  const cut = { any: false };
  const out = block(body, indent, 0, cut, omit);
  return cut.any ? `${out}\n${indent}(some values are cut; --json shows them whole)` : out;
}

const COMPACT_MAX = 160;
const TEXT_DEPTH = 3;
const TIME_KEY = /(?:^at|^now|At|Time)$/;
/** Tester #738: the one way human text prints a time -- a millisecond epoch as ISO 8601 (UTC), never the bare number. */
export const isoTime = (ms: number): string => new Date(ms).toISOString();
/** A millisecond epoch between 2001 and 2286 under a time-named key, as ISO 8601; anything else unchanged. */
export function scalarText(key: string, value: unknown): string {
  if (typeof value === "number" && Number.isSafeInteger(value) && value >= 1e12 && value < 1e13 && TIME_KEY.test(key)) return isoTime(value);
  return String(value);
}

function block(body: unknown, indent: string, depth: number, cut: { any: boolean }, omit: ReadonlySet<string> = new Set()): string {
  if (body === null || typeof body !== "object") return `${indent}${String(body)}`;
  if (Array.isArray(body)) return body.length === 0 ? `${indent}(none)` : body.map((item) => item !== null && typeof item === "object" && !fits(item) && depth < TEXT_DEPTH
    ? `${indent}-\n${block(item, `${indent}    `, depth + 1, cut)}`
    : `${indent}- ${oneLine(item, cut)}`).join("\n");
  const lines: string[] = [];
  for (const [key, value] of Object.entries(body)) {
    // Issue #140: an absent field is left out, not printed as `key: undefined` (plan show without --version).
    if (value === undefined || omit.has(key)) continue;
    if (value === null || typeof value !== "object") lines.push(`${indent}${key}: ${scalarText(key, value)}`);
    else if (Array.isArray(value)) lines.push(`${indent}${key}: ${value.length === 0 ? "(none)" : ""}`, ...(value.length === 0 ? [] : [block(value, `${indent}  `, depth + 1, cut)]));
    else if (fits(value) || depth >= TEXT_DEPTH) lines.push(`${indent}${key}: ${oneLine(value, cut)}`);
    else lines.push(`${indent}${key}:`, block(value, `${indent}  `, depth + 1, cut));
  }
  return lines.length === 0 ? `${indent}(empty)` : lines.join("\n");
}

const fits = (value: unknown): boolean => (JSON.stringify(value) ?? "").length <= COMPACT_MAX;
function oneLine(value: unknown, cut: { any: boolean }): string {
  if (!fits(value)) cut.any = true;
  return compact(value);
}

export function compact(value: unknown, max = 160): string {
  const json = JSON.stringify(value) ?? String(value);
  return json.length <= max ? json : `${json.slice(0, max - 1)}…`;
}

export const field = (body: unknown, key: string): unknown => (body !== null && typeof body === "object" ? (body as Record<string, unknown>)[key] : undefined);
