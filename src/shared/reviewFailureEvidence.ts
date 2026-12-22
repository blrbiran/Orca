/**
 * Requirement-review output-cap evidence (#777): the one fixed provider message ccloop saves for a review call that
 * ended at the output cap, and the fixed summary phrase Orca renders after its normalized error code. The detail is
 * matched whole after surrounding whitespace trim -- never as a substring of an answer, another error, or a success.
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
