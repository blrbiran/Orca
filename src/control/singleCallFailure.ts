import { createRedactor, redactFull } from "../agentTranscript/redact.js";
import { isMaxOutputTokensFailureCause } from "../shared/reviewFailureEvidence.js";
import { FAILURE_DETAIL_MAX, type RunFailureCause } from "./driveRecord.js";
import { cutUtf8 } from "./noChange.js";

/** The record facts these helpers read; a structural subset of SingleCallRecordFacts, kept here to stay leaf-level. */
export interface SingleCallFailureFacts {
  outcome: "complete" | "aborted" | "failed";
  failureCause: { cause: string; detail: string | null } | null;
  errorCode?: string | null;
}

/** The shared exact predicate for the saved failed review record that hit Codex's max_output_tokens cap. */
export function isMaxOutputTokensReviewFailure(failure: string | null, facts: SingleCallFailureFacts | undefined): boolean {
  // ccloop prints `<code>[: <reason>]`; only the normalized code's head can be `codex-exit-error`.
  const normalizedCode = typeof facts?.errorCode === "string" ? facts.errorCode.split(":", 1)[0]! : null;
  return facts?.outcome === "failed"
    && normalizedCode === "codex-exit-error"
    && failure === "codex-exit-error"
    && isMaxOutputTokensFailureCause(facts.failureCause ?? undefined);
}

/**
 * One bounded, single-line rendering of ccloop's diagnostic text for persistence in the existing `drive.failureCause`.
 * Credential-like fragments go through the transcript redactor's shared shapes; absolute private paths and control
 * characters never reach the record or the single-line run view, and a cut keeps whole UTF-8 characters (with an
 * ellipsis saying it was cut, never silently wrapping the diagnostic into another message).
 */
const redactor = createRedactor({});
const PRIVATE_PATH = /(^|[\s("'`=,;])(?:~?\/[^\s"'`)\]]*|file:\/\/\/[^\s"'`)\]]*|[A-Za-z]:\\[^\s"'`)\]]+)/g;
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g;
const CUT_MARK = "…";

function boundUtf8(text: string, max: number): string {
  if (Buffer.byteLength(text, "utf8") <= max) return text;
  return `${cutUtf8(text, max - Buffer.byteLength(CUT_MARK, "utf8"))}${CUT_MARK}`;
}

export function boundedFailureDetail(detail: string | null | undefined): string | null {
  if (typeof detail !== "string") return null;
  const flat = redactFull(redactor, detail)
    .replace(PRIVATE_PATH, "$1[redacted]")
    .replace(CONTROL_CHARACTERS, " ")
    .replace(/\s+/g, " ")
    .trim();
  return flat === "" ? null : boundUtf8(flat, FAILURE_DETAIL_MAX);
}

/** The existing single-call failure-cause shape, bounded through one builder for every purpose. */
export function boundedFailureCauseOf(facts: SingleCallFailureFacts | undefined): RunFailureCause | null {
  const raw = facts?.failureCause ?? null;
  if (raw === null || typeof raw.cause !== "string" || raw.cause.length === 0) return null;
  return { cause: raw.cause, phase: null, retries: 0, detail: boundedFailureDetail(raw.detail) };
}

/** `blockedRunFields`: a C-blocked single call keeps the bounded cause while its accounting stays unresolved. */
export function keptFailureCause(_settled: unknown, _at: number, facts?: SingleCallFailureFacts): { run: Record<string, unknown>; drive: { failureCause?: RunFailureCause } } {
  const cause = boundedFailureCauseOf(facts);
  return { run: {}, drive: cause === null ? {} : { failureCause: cause } };
}
