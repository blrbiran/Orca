export const ORPHAN_AUTO_BATCH = 10;
export const ORPHAN_AUTO_PASS_LIMIT = 200;

export type ReclaimEdges = ReadonlyMap<string, ReadonlySet<string>>;
export const groupNode = (id: string): string => `group:${id}`;
export const artifactNode = (id: string): string => `artifact:${id}`;

export function linkReclaim(edges: Map<string, Set<string>>, from: string, to: string): void {
  if (from === to) return;
  const targets = edges.get(from) ?? new Set<string>();
  targets.add(to);
  edges.set(from, targets);
}

/** A retained predecessor holds everything it can still reach. */
export function propagateReclaimHolds(edges: ReclaimEdges, from: Iterable<string>, onHold: (node: string, predecessor: string) => void): Set<string> {
  const held = new Set(from);
  const visit = [...held];
  for (let i = 0; i < visit.length; i++) {
    const node = visit[i]!;
    for (const target of edges.get(node) ?? []) {
      if (held.has(target)) continue;
      held.add(target);
      visit.push(target);
      onHold(target, node);
    }
  }
  return held;
}

/** A unit is ready when no distinct component that must still go first can reach it. */
function readyUnits<Group extends { groupId: string }>(groups: readonly Group[], edges: ReclaimEdges): Group[][] {
  const byNode = new Map(groups.map(group => [groupNode(group.groupId), group]));
  // The allocated graph is only the part reachable from an eligible group. A file that nobody selected mentions is not an owner.
  const liveNodes = propagateReclaimHolds(edges, byNode.keys(), () => {});
  const back = new Map<string, string[]>();
  const follow = (node: string) => {
    const targets = edges.get(node) ?? [];
    for (const next of targets) {
      const list = back.get(next) ?? [];
      list.push(node); back.set(next, list);
    }
    return targets;
  };
  const order = referenceOrder(liveNodes, follow);
  const component = new Map<string, number>();
  let componentCount = 0;
  for (const root of order) {
    if (component.has(root)) continue;
    const unit = componentCount++;
    const stack = [root];
    component.set(root, unit);
    while (stack.length > 0) {
      for (const prev of back.get(stack.pop()!) ?? []) {
        if (component.has(prev)) continue;
        component.set(prev, unit);
        stack.push(prev);
      }
    }
  }
  // A group-less component is a resource on a path from a candidate. It still conveys ordering to its successors.
  const blocked = new Set<number>();
  for (const node of liveNodes) {
    for (const next of edges.get(node) ?? []) {
      const here = component.get(node)!, there = component.get(next)!;
      if (here !== there) blocked.add(there);
    }
  }
  // The input is already in stable group order; Map insertion order breaks ties between ready units.
  const ready = new Map<number, Group[]>();
  for (const [node, group] of byNode) {
    const unit = component.get(node)!;
    if (blocked.has(unit)) continue;
    const members = ready.get(unit) ?? [];
    members.push(group);
    ready.set(unit, members);
  }
  return [...ready.values()];
}

/** Holders precede targets across components. Inside a cycle effects are not atomic. */
export function referenceOrder(nodes: Iterable<string>, targetsOf: (node: string) => Iterable<string>): string[] {
  const seen = new Set<string>();
  const finish: string[] = [];
  for (const root of nodes) {
    if (seen.has(root)) continue;
    const stack: Array<{ node: string; after: boolean }> = [{ node: root, after: false }];
    while (stack.length > 0) {
      const { node, after } = stack.pop()!;
      if (after) { finish.push(node); continue; }
      if (seen.has(node)) continue;
      seen.add(node);
      stack.push({ node, after: true });
      for (const next of targetsOf(node)) if (!seen.has(next)) stack.push({ node: next, after: false });
    }
  }
  return finish.reverse();
}

export function selectOrphanBatch<Group extends { groupId: string }>(groups: readonly Group[], edges: ReclaimEdges, room: number,
  workRefusal: (groups: readonly Group[]) => string | null = () => null): {
  batch: Group[]; oversized: Array<{ groups: Group[]; detail: string }>;
} {
  const batch: Group[] = [];
  const oversized: Array<{ groups: Group[]; detail: string }> = [];
  for (const unit of readyUnits(groups, edges)) {
    const detail = unit.length > ORPHAN_AUTO_PASS_LIMIT ? `groups ${unit.length} > ${ORPHAN_AUTO_PASS_LIMIT}` : workRefusal(unit);
    if (detail !== null) { oversized.push({ groups: unit, detail }); continue; }
    if (unit.length + batch.length > room) continue;
    if (batch.length > 0 && (unit.length + batch.length > ORPHAN_AUTO_BATCH || workRefusal([...batch, ...unit]) !== null)) continue;
    batch.push(...unit);
  }
  return { batch, oversized };
}
