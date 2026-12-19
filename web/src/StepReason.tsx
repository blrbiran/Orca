import type { JSX } from "react";
import { explainRunReason } from "./refusalExplain.js";
import { reasonCode } from "./runFacts.js";

/**
 * Issue #56: a step's reason code in words, as the group view's RunReason explains it, with the raw code kept as small
 * secondary text; a code this panel has no words for is shown as sent. Overview's queue rows and the board's needs-you
 * line (#749, the summary's `needsYouStep`) both say a reason through this one function.
 */
export function StepReason({ reason }: { reason: string }): JSX.Element {
  const words = explainRunReason(reasonCode(reason));
  return words === null ? <>{reason}</> : <>{words} <small><code>{reason}</code></small></>;
}
