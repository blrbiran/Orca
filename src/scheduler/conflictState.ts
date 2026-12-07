/**
 * #644 S5: `ConflictState` moved out of `land.ts` when the legacy round engine's landing helper retired with it.
 * `land.ts` itself is gone; this type is what its callers (`reconcile.ts`, `ledgerWiring.ts`, `driverLanding.ts`)
 * actually needed — a plain shape, no behaviour. Type-only, so it adds no runtime edge.
 */
export interface ConflictState {
  copyPath: string;
  wTip: string;
  incomingRef: string;
  conflictedPaths: string[];
}
