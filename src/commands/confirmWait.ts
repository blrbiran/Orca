import { AWAITING_CONFIRM_CODES } from "../control/workHealth.js";

type AwaitingConfirmCode = (typeof AWAITING_CONFIRM_CODES)[number];

/** Tester #552: why a draft's automatic confirm waits for a person (autoConfirm.ts PERSON_CONFIRM_CODES), in words. */
const WHY: Readonly<Record<AwaitingConfirmCode, string>> = {
  "limited": "has a token limit, so Orca does not confirm it",
  "delivery-scheme": "delivers by a scheme a person approves",
  "defaults-missing": "cannot be confirmed by Orca without a default agent profile",
  "proposal-not-editable": "has a budget proposal Orca cannot confirm (orca proposal show)",
  "already-attempted": "was refused by Orca's automatic confirm (orca group show says why)",
  "correction-debug": "is a debug group: check its write set",
  "full-suite-unset": "names a full suite no task runs, and this project sets no full-suite command (orca check set integration-check --command '<the suite>' --as-person)",
};

/**
 * #668/#749 follow-up: the one wording of a confirm wait, which `orca status` (its needing-you list) and `orca group brief`
 * (its next line) both print, so the two never say the same step differently. Tester #551: the confirm a draft without
 * a full-suite command needs carries --without-full-suite.
 */
export function confirmWait(groupId: string, code: string): { why: string; action: string; command: string } {
  const known = (AWAITING_CONFIRM_CODES as readonly string[]).includes(code) ? code as AwaitingConfirmCode : null;
  return {
    why: known === null ? `waits for a person (${code})` : WHY[known],
    action: known === "full-suite-unset" ? "or confirm without it" : "confirm to start",
    command: `orca group confirm ${groupId}${known === "full-suite-unset" ? " --without-full-suite" : ""}`,
  };
}
