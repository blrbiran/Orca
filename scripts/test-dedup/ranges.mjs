// Range flattening shared by the probe (copied into the clone with it) and the core. No imports: the probe runs inside
// the clone's vitest workers and must not load anything from this checkout.

/**
 * V8 block coverage of one script ({functions: [{ranges: [{startOffset, endOffset, count}]}]}) → the covered segments
 * [[start, end), ...], sorted and merged. Ranges nest; an inner range's count overrides its outer one's.
 */
export function flattenRanges(functions) {
  const ranges = [];
  let order = 0;
  for (const fn of functions) for (const r of fn.ranges) ranges.push({ s: r.startOffset, e: r.endOffset, c: r.count, o: order++ });
  if (ranges.length === 0) return [];
  const bounds = [...new Set(ranges.flatMap((r) => [r.s, r.e]))].sort((a, b) => a - b);
  const at = new Map(bounds.map((b, i) => [b, i]));
  const counts = new Array(bounds.length - 1).fill(0);
  // Outer first: by start ascending, end descending, then report order (a function's own range precedes its blocks).
  ranges.sort((a, b) => a.s - b.s || b.e - a.e || a.o - b.o);
  for (const r of ranges) for (let i = at.get(r.s); i < at.get(r.e); i++) counts[i] = r.c;
  const out = [];
  for (let i = 0; i < counts.length; i++) {
    if (counts[i] <= 0) continue;
    const last = out[out.length - 1];
    if (last && last[1] === bounds[i]) last[1] = bounds[i + 1];
    else out.push([bounds[i], bounds[i + 1]]);
  }
  return out;
}

/** Merges segment lists of one script (from several runs or cases) into one sorted, merged list. */
export function unionSegments(lists) {
  const all = lists.flat().slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const out = [];
  for (const [s, e] of all) {
    const last = out[out.length - 1];
    if (last && s <= last[1]) last[1] = Math.max(last[1], e);
    else out.push([s, e]);
  }
  return out;
}

