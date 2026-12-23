import { finiteCommitment, type BudgetAmount } from "./tokenPolicy.js";

export const PROJECTED_ATTEMPTS = "projected-v1";

export interface RunAttemptAccounting {
  attemptAccounting?: typeof PROJECTED_ATTEMPTS;
  resumesAttemptOf?: string;
}

export function projectedPredecessor(run: unknown): string | null {
  const record = run as RunAttemptAccounting;
  return record.attemptAccounting === PROJECTED_ATTEMPTS && typeof record.resumesAttemptOf === "string"
    ? record.resumesAttemptOf : null;
}

/** A resumed work attempt is already charged to the group. The provider still needs its raw slot. */
export function groupWorkAttempts(attempts: number, overlaps: boolean): number {
  return overlaps ? Math.max(0, attempts - 1) : attempts;
}

export function groupWorkAttemptDelta(before: number, after: number, overlaps: boolean): number {
  return groupWorkAttempts(after, overlaps) - groupWorkAttempts(before, overlaps);
}

/** G(grant) - G(cumulative), using the persisted raw remainder, including zero after a proved release. */
export function groupWorkCommitment(remaining: BudgetAmount, cumulativeAttempts: number, overlaps: boolean) {
  const held = finiteCommitment(remaining);
  return { ...held, attempts: groupWorkAttempts(held.attempts, overlaps && cumulativeAttempts === 0) };
}
