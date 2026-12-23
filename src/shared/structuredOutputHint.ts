/**
 * #122: some third-party providers behind codex refuse `--output-schema` with a 400 about the response format (`text.format`,
 * `response_format`, `output_schema`, `json_schema`). ccloop has an opt-in for them -- `"structuredOutput": "prompt"` on that
 * codex installation in the agents table -- and never chooses it by itself, so a person has to be told. True when any of the
 * run's failure texts is such a refusal. Shared by the CLI's `run show` and the Web's run reason, so it imports nothing.
 */
const FORMAT_FIELD = /text\.format|response_format|output_schema|json_schema/i;
const BAD_REQUEST = /\b400\b|bad request|invalid_request_error/i;

export function rejectsOutputSchema(texts: ReadonlyArray<string | null | undefined>): boolean {
  return texts.some((text) => typeof text === "string" && FORMAT_FIELD.test(text) && BAD_REQUEST.test(text));
}

/**
 * Requirement-review output-cap evidence (#777): the one fixed provider message ccloop saves for a review call that
 * ended at the output cap, and the fixed summary phrase Orca renders after its normalized error code. The detail is
 * matched whole after surrounding whitespace trim -- never as a substring of an answer, another error, or a success.
 * Defined here because this shared failure-text module is already reached by the CLI, server and Web; the #777 wrapper
 * in reviewFailureEvidence.ts re-exports it for the server-side callers.
 */
export const MAX_OUTPUT_TOKENS_FAILURE_DETAIL = "Incomplete response returned, reason: max_output_tokens";
export const MAX_OUTPUT_TOKENS_SUMMARY_MARKER = "provider reported max_output_tokens";

/** The saved ccloop detail is the complete exact message (surrounding whitespace only). */
export function isMaxOutputTokensFailureDetail(detail: unknown): detail is string {
  return typeof detail === "string" && detail.trim() === MAX_OUTPUT_TOKENS_FAILURE_DETAIL;
}

/** ccloop leaves this cause `unknown`; a typed cause such as quota is not this failure. */
export function isMaxOutputTokensFailureCause(cause: { cause?: unknown; detail?: unknown } | null | undefined): boolean {
  return cause?.cause === "unknown" && isMaxOutputTokensFailureDetail(cause.detail);
}
