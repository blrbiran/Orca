/**
 * Requirement-review output-cap evidence (#777). The single definition lives in structuredOutputHint.ts (already in the
 * Web's shared graph and reused by the CLI, server and Web); this module keeps the server-side import path.
 */
export {
  MAX_OUTPUT_TOKENS_FAILURE_DETAIL,
  MAX_OUTPUT_TOKENS_SUMMARY_MARKER,
  isMaxOutputTokensFailureCause,
  isMaxOutputTokensFailureDetail,
} from "./structuredOutputHint.js";
