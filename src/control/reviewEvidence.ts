/**
 * Tester #544, second half (spec docs/superpowers/specs/2026-12-02-review-evidence-checked-design.md, Revision 1). The
 * requirement reviewer says, for every piece of evidence, what it checked there; for a prohibition it lists what it
 * inspected and every occurrence bearing on the relation, verbatim. Code checks that listing against the material the
 * prompt actually showed (L1-L4). A failure never changes a verdict: it is asked again once, then shown as `unverified`.
 * Code does not claim the listing is complete, nor that an occurrence does or does not break the relation.
 */

/**
 * §2.3: the floor under the reviewer's own `prohibition` flag, measured on the 32 criteria stored on one machine: it flags
 * the two real prohibitions there and not "仅 owner 可用 … 不能操作". `only`, `without`, `cannot`, `仅`, `不能`, `不再`, `不可`,
 * `勿` were too noisy to keep.
 */
export const PROHIBITION_PATTERN = /\b(?:must not|mustn't|must never|shall not|should not|may not|do not|does not|don't|doesn't|never|unchanged|no existing)\b|不得|不应|不允许|不准|不许|禁止|严禁|不要|只能|不(?:修改|改动|改|引入|依赖|调用|导入|写|删除|新增|包含)/i;
export const isProhibition = (text: string): boolean => PROHIBITION_PATTERN.test(text);

/** §2.1: what the stored listing keeps (the lint reads the uncut answer). */
export const LISTING_LIMITS = Object.freeze({ paths: 3, occurrences: 6, textBytes: 120, checkedBytes: 300 });

/** The record pseudo-paths (requirementReview.ts REVIEW_RECORD_PATHS) all read the one records segment. */
export const RECORDS_SEGMENT = "orca:records";
/** §2.5: the markers Orca writes around a file it shows whole. */
export const fullContentHeader = (path: string): string => `=== Full content at the reviewed tip: ${path} ===`;
export const fullContentFooter = (path: string): string => `=== end of ${path} ===`;
export const RECORDS_HEADING = "What Orca recorded beyond the diff:";

export interface Segment { kind: "diff" | "full" | "records"; lines: string[] }

/** `diff --git a/P b/P` with renames off: both halves are the same path, so it is the header split in half. */
function diffPath(line: string): string | null {
  const rest = line.slice("diff --git a/".length);
  if ((rest.length - 3) % 2 !== 0) return null;
  const half = (rest.length - 3) / 2;
  const a = rest.slice(0, half), sep = rest.slice(half, half + 3), b = rest.slice(half + 3);
  return sep === " b/" && a === b && a.length > 0 ? a : null;
}

/**
 * §2.4: the prompt Orca sent, cut into what each path showed -- a file's slice of a diff (from git's own `diff --git` line,
 * keyed `<key>:P` under a multi-directory heading), a file shown whole (Orca's markers), and one records segment. A path git
 * still quotes has no segment: its listing is unverified, never refused.
 */
export function reviewMaterialSegments(prompt: string): Map<string, Segment> {
  const segments = new Map<string, Segment>();
  const records: string[] = [];
  let current: Segment | null = null, dirKey: string | null = null, full: string | null = null, inRecords = false;
  for (const line of prompt.split("\n")) {
    if (full !== null) {
      if (line === fullContentFooter(full)) { full = null; current = null; continue; }
      current!.lines.push(line);
      continue;
    }
    const heading = /^Directory (\S+) \((?:repository|folder)\): files changed and diff/.exec(line);
    if (heading !== null) { dirKey = heading[1]!; current = null; continue; }
    const fullMatch = /^=== Full content at the reviewed tip: (.+) ===$/.exec(line);
    if (fullMatch !== null) { full = fullMatch[1]!; current = { kind: "full", lines: [] }; segments.set(full, current); continue; }
    if (line === RECORDS_HEADING) { inRecords = true; continue; }
    if (inRecords) { if (line === "") inRecords = false; else records.push(line); continue; }
    if (line.startsWith("Project-wide check ")) { records.push(line); continue; }
    if (line.startsWith("diff --git a/")) {
      const path = diffPath(line);
      current = path === null ? null : { kind: "diff", lines: [] };
      if (path !== null) segments.set(dirKey === null ? path : `${dirKey}:${path}`, current!);
      continue;
    }
    if (line === "") { current = null; continue; }
    if (current !== null) current.lines.push(line);
  }
  segments.set(RECORDS_SEGMENT, { kind: "records", lines: records });
  return segments;
}

const collapse = (text: string): string => text.replace(/\s+/g, " ").trim();

/**
 * §2.4 L4: the quote, whitespace collapsed, one leading `+` dropped and a trailing `…`/`...` read as "and more", is in the
 * segment's shown text. In a diff only added and context lines count: a quoted removed line is not in the delivered work.
 */
export function occurrenceShown(segment: Segment, text: string): boolean {
  let quote = collapse(text);
  if (quote.startsWith("+") && !quote.startsWith("++")) quote = quote.slice(1).trim();
  if (quote.endsWith("…")) quote = quote.slice(0, -1).trim();
  else if (quote.endsWith("...")) quote = quote.slice(0, -3).trim();
  if (quote === "") return false;
  const shown = segment.kind !== "diff" ? segment.lines
    : segment.lines.filter((line) => (line.startsWith("+") && !line.startsWith("+++ ")) || line.startsWith(" ")).map((line) => line.slice(1));
  return collapse(shown.join("\n")).includes(quote);
}

export interface AnswerEvidence { path: string; line: number | null; checked: string }
export interface Occurrence { line: number | null; text: string }
export interface Inspected { path: string; occurrences: Occurrence[] }
export interface AnswerCriterion { id: string; verdict: "met" | "not-met" | "cannot-judge"; evidence: AnswerEvidence[]; prohibition: boolean; inspected: Inspected[] }

/** L1-L4 for one criterion: the reasons it failed (empty: none) and its listing with every unshown occurrence dropped. */
export function lintCriterion(criterion: AnswerCriterion, text: string, segments: ReadonlyMap<string, Segment>, recordPaths: ReadonlySet<string>):
  { prohibition: boolean; reasons: string[]; inspected: Inspected[] } {
  const reasons = new Set<string>();
  if (criterion.evidence.some((e) => e.checked.trim() === "")) reasons.add("checked-empty");
  const prohibition = criterion.prohibition || isProhibition(text);
  if (prohibition && criterion.verdict === "met" && criterion.inspected.length === 0) reasons.add("prohibition-unlisted");
  const inspected = criterion.inspected.map((entry) => {
    const segment = recordPaths.has(entry.path) ? segments.get(RECORDS_SEGMENT) : segments.get(entry.path);
    if (segment === undefined) { reasons.add("inspected-unshown"); return { path: entry.path, occurrences: [] }; }
    const kept = entry.occurrences.filter((occurrence) => occurrenceShown(segment, occurrence.text));
    if (kept.length !== entry.occurrences.length) reasons.add("occurrence-unshown");
    return { path: entry.path, occurrences: kept };
  });
  return { prohibition, reasons: [...reasons].sort(), inspected };
}

/** A string cut to `bytes` UTF-8 bytes on a character boundary. */
function cut(text: string, bytes: number): string {
  if (Buffer.byteLength(text, "utf8") <= bytes) return text;
  let out = "";
  for (const ch of text) { if (Buffer.byteLength(out + ch, "utf8") > bytes) break; out += ch; }
  return out;
}

/** §2.1: the stored copy of a listing, within LISTING_LIMITS; `cut` when anything was dropped or shortened. */
export function storedListing(inspected: readonly Inspected[]): { inspected: Inspected[]; cut: boolean } {
  let wasCut = inspected.length > LISTING_LIMITS.paths;
  const kept = inspected.slice(0, LISTING_LIMITS.paths).map((entry) => {
    if (entry.occurrences.length > LISTING_LIMITS.occurrences) wasCut = true;
    return { path: entry.path, occurrences: entry.occurrences.slice(0, LISTING_LIMITS.occurrences).map((o) => {
      const text = cut(o.text, LISTING_LIMITS.textBytes);
      if (text !== o.text) wasCut = true;
      return { line: o.line, text };
    }) };
  });
  return { inspected: kept, cut: wasCut };
}
export const storedChecked = (checked: string): string => cut(checked, LISTING_LIMITS.checkedBytes);
