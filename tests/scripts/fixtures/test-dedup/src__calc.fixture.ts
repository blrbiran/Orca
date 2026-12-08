// @ts-nocheck -- fixture source, typechecked only as the copy the criterion builds (spec 2026-12-09 §9.2)
export function add(a: number, b: number): number {
  return a + b;
}

export function describeSign(n: number): { value: number; label: string } {
  if (n > 0) return { value: n, label: "positive number" };
  return { value: n, label: "not a positive number" };
}

export function next(i: number): number {
  return i + 1;
}
