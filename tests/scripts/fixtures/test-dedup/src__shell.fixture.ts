// @ts-nocheck -- fixture source, typechecked only as the copy the criterion builds (spec 2026-12-09 §9.2)
// Used only by the child-process fixtures (spec §13-§14), so they cannot change the base/dup survivors.
export function twice(n: number): number {
  return n * 2;
}
