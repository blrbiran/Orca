/**
 * Board spec 2026-10-03 D1: where each task of a group sits in the drawn dependency graph. Pure code (Rule 5): a task's
 * layer is the length of the longest dependency path to it, and inside a layer tasks are ordered by id -- then, from the
 * second layer on, by barycenter (#232): the mean row of the tasks each one depends on, ties by id, so edges between
 * layers cross less; #606 refines that with upward and downward sweeps and neighbour swaps. Pure and deterministic: the same items give the same layout whatever their order. A dependency on
 * a task the view does not carry is not drawn but counted, and an edge that would close a cycle (the server refuses
 * one; the page must still not hang) is dropped and counted, so the graph never hides either silently.
 * #271: by default the drawing is the transitive reduction -- an edge A->C is not drawn when A reaches C through another
 * drawn path (A->B->C); such implied edges are counted (`implied`) so the page can say so. The data is unchanged, and a
 * caller whose edges are themselves the subject (the board's group graph, where each edge can be removed) passes
 * `reduce: false` to keep them all.
 */
export interface LayoutNode { taskId: string; layer: number; index: number }
export interface DependencyLayout {
  nodes: LayoutNode[];
  /** `from` must finish before `to` starts. */
  edges: Array<{ from: string; to: string }>;
  layers: number;
  missing: number;
  cycleEdges: number;
  /** #271: declared edges not drawn because another drawn path already implies them. */
  implied: number;
}

/** UTF-16 code unit order, as the server's `compareText` (src/control/webProtocol.ts): never `localeCompare`. */
export const compareText = (left: string, right: string): number => (left < right ? -1 : left > right ? 1 : 0);

// The crossing search is optional; dense Board graphs retain downward barycentric order rather than blocking a render.
const MAX_CROSSING_WORK = 1_000_000;
const CROSSING_ROUNDS = 4;

export function layoutDependencies(items: ReadonlyArray<{ taskId: string; dependencyTaskIds: readonly string[] }>, options: { reduce?: boolean } = {}): DependencyLayout {
  const known = new Map(items.map((item) => [item.taskId, item]));
  const layer = new Map<string, number>();
  const visiting = new Set<string>();
  const edges: DependencyLayout["edges"] = [];
  let missing = 0;
  let cycleEdges = 0;
  for (const item of items) {
    for (const dependency of item.dependencyTaskIds) {
      if (!known.has(dependency)) missing += 1;
    }
  }
  const visit = (taskId: string): number => {
    const done = layer.get(taskId);
    if (done !== undefined) return done;
    visiting.add(taskId);
    let depth = 0;
    for (const dependency of [...known.get(taskId)!.dependencyTaskIds].sort()) {
      if (!known.has(dependency)) continue;
      if (visiting.has(dependency)) { cycleEdges += 1; continue; }
      edges.push({ from: dependency, to: taskId });
      depth = Math.max(depth, visit(dependency) + 1);
    }
    visiting.delete(taskId);
    layer.set(taskId, depth);
    return depth;
  };
  const ids = [...known.keys()].sort();
  for (const taskId of ids) visit(taskId);
  // #271: an edge is implied when its source reaches its target through another of its successors. The kept edges are
  // acyclic (a closing edge was dropped above), so the walk ends.
  const successors = new Map<string, string[]>();
  for (const edge of edges) successors.set(edge.from, [...(successors.get(edge.from) ?? []), edge.to]);
  const reaches = (from: string, target: string): boolean => {
    const seen = new Set<string>(), stack = [from];
    while (stack.length > 0) {
      const at = stack.pop()!;
      if (at === target) return true;
      if (seen.has(at)) continue;
      seen.add(at);
      stack.push(...(successors.get(at) ?? []));
    }
    return false;
  };
  const drawn = options.reduce === false ? edges
    : edges.filter((edge) => !(successors.get(edge.from) ?? []).some((next) => next !== edge.to && reaches(next, edge.to)));
  const implied = edges.length - drawn.length;
  const byLayer = new Map<number, string[]>();
  for (const taskId of ids) {
    const at = layer.get(taskId)!;
    byLayer.set(at, [...(byLayer.get(at) ?? []), taskId]);
  }
  // #232: one downward barycenter pass. Layer 0 keeps id order; each later layer is ordered by the mean row of its drawn
  // dependencies (all in earlier layers, so already placed), ties by id.
  const row = new Map<string, number>();
  const dependenciesOf = new Map<string, string[]>(), dependentsOf = new Map<string, string[]>();
  for (const edge of drawn) {
    dependenciesOf.set(edge.to, [...(dependenciesOf.get(edge.to) ?? []), edge.from]);
    dependentsOf.set(edge.from, [...(dependentsOf.get(edge.from) ?? []), edge.to]);
  }
  const order = new Map<number, string[]>();
  const layerKeys = [...byLayer.keys()].sort((left, right) => left - right);
  const place = (at: number, ordered: string[]) => { order.set(at, ordered); ordered.forEach((taskId, index) => row.set(taskId, index)); };
  const barycenter = (taskId: string, neighbours: Map<string, string[]>): number => {
    const rows = (neighbours.get(taskId) ?? []).map((other) => row.get(other)!);
    return rows.length === 0 ? row.get(taskId) ?? 0 : rows.reduce((sum, value) => sum + value, 0) / rows.length;
  };
  for (const at of layerKeys) {
    place(at, at === 0 ? [...byLayer.get(at)!] : [...byLayer.get(at)!].sort((left, right) => barycenter(left, dependenciesOf) - barycenter(right, dependenciesOf) || compareText(left, right)));
  }
  // One initial score, then at most one score per round plus two per neighbour swap. Count pieces per gap with a
  // difference array before allocating any pieces. Each score visits at most n*(n+1)/2 pieces/pairs per gap.
  const swaps = ids.length - layerKeys.length;
  let search = false;
  if (swaps > 0) {
    const changeAt = new Array<number>(layerKeys.length).fill(0);
    for (const edge of drawn) {
      changeAt[layer.get(edge.from)!]! += 1;
      changeAt[layer.get(edge.to)!]! -= 1;
    }
    let pieces = 0, scoreWork = 0;
    for (const change of changeAt) {
      pieces += change;
      scoreWork += pieces * (pieces + 1) / 2;
    }
    search = scoreWork * (1 + CROSSING_ROUNDS * (1 + 2 * swaps)) <= MAX_CROSSING_WORK;
  }
  if (search) {
    // #606: the single downward pass cannot see what comes after a layer, and ties fall to id order. A few deterministic
    // rounds of an upward sweep (mean row of a task's dependents), a downward sweep, and swaps of neighbours in a layer
    // that uncross edges; the ordering with the fewest crossings across the gaps between layers is kept (the earliest on a tie),
    // so the result never crosses more than the downward pass. Ties in a sweep keep the current order.
    // Tester #606: an edge that skips a layer is drawn along a lane below that layer's rows (graphGeometry), so it is
    // counted as one piece per gap it crosses, with BELOW for its end in a skipped layer. Counting adjacent edges alone
    // missed the filed graph's one crossing (a lane under plan-readme against plan-integration->plan-readme).
    const BELOW = 1e9;
    const gaps: Array<Array<{ from: string | null; to: string | null }>> = layerKeys.slice(1).map(() => []);
    for (const edge of drawn) {
      const start = layer.get(edge.from)!, end = layer.get(edge.to)!;
      for (let gap = start; gap < end; gap += 1) {
        gaps[gap]!.push({ from: gap === start ? edge.from : null, to: gap + 1 === end ? edge.to : null });
      }
    }
    const crossings = (): number => {
      const rowOf = (taskId: string | null): number => (taskId === null ? BELOW : row.get(taskId)!);
      let count = 0;
      for (const pieces of gaps) {
        for (let i = 0; i < pieces.length; i += 1) {
          const left = pieces[i]!, from = rowOf(left.from), to = rowOf(left.to);
          for (let j = i + 1; j < pieces.length; j += 1) {
            const right = pieces[j]!;
            if ((from - rowOf(right.from)) * (to - rowOf(right.to)) < 0) count += 1;
          }
        }
      }
      return count;
    };
    const sweep = (layers: number[], neighbours: Map<string, string[]>) => {
      for (const at of layers) place(at, [...order.get(at)!].sort((left, right) => barycenter(left, neighbours) - barycenter(right, neighbours) || row.get(left)! - row.get(right)!));
    };
    let best = { count: crossings(), order: new Map(order) };
    for (let round = 0; round < CROSSING_ROUNDS && best.count > 0; round += 1) {
      sweep([...layerKeys].reverse().slice(1), dependentsOf);
      sweep(layerKeys.slice(1), dependenciesOf);
      for (const at of layerKeys) {
        for (let index = 0; index + 1 < order.get(at)!.length; index += 1) {
          const before = crossings(), current = order.get(at)!, swapped = [...current];
          [swapped[index], swapped[index + 1]] = [swapped[index + 1]!, swapped[index]!];
          place(at, swapped);
          if (crossings() >= before) place(at, current);
        }
      }
      if (crossings() < best.count) best = { count: crossings(), order: new Map(order) };
    }
    for (const [at, ordered] of best.order) place(at, ordered);
  }
  const nodes: LayoutNode[] = layerKeys.flatMap((at) => order.get(at)!.map((taskId, index) => ({ taskId, layer: at, index })));
  nodes.sort((left, right) => compareText(left.taskId, right.taskId));
  const key = (edge: { from: string; to: string }): string => `${edge.from}\0${edge.to}`;
  drawn.sort((left, right) => (key(left) < key(right) ? -1 : 1));
  return { nodes, edges: drawn, layers: byLayer.size, missing, cycleEdges, implied };
}

/**
 * Tester #296: the work-items table read in plan order, which the canonical plan stores sorted by task id -- an
 * alphabetical list that matched neither the split nor the graph. The table follows the graph instead: by layer (left to
 * right), then by the row inside the layer. The layout is of `all` (the whole group), so a label filter that hides some
 * rows does not reorder the rest.
 */
export function orderByLayout<T extends { taskId: string }>(shown: readonly T[], all: ReadonlyArray<{ taskId: string; dependencyTaskIds: readonly string[] }>): T[] {
  const at = new Map(layoutDependencies(all).nodes.map((node) => [node.taskId, node]));
  return [...shown].sort((left, right) => {
    const a = at.get(left.taskId), b = at.get(right.taskId);
    if (a === undefined || b === undefined) return a === b ? compareText(left.taskId, right.taskId) : a === undefined ? 1 : -1;
    return a.layer - b.layer || a.index - b.index;
  });
}
