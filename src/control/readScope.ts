import type { BudgetProposalRecord, ArchivedPlanAuthority } from "./queries.js";
import type { ControlStore } from "./store.js";

/**
 * A request-scoped memo for the authority records a synchronous read derives again and again.
 *
 * A group view reads one group's plan and proposal once per *task*: `validateRetryGrantSource` asks for the proposal,
 * the proposal asks for the archived plan, and the archived plan re-validates every task contract with a zod parse, a
 * canonical re-encode and a sha256. With N tasks that is O(N^2) work and O(N^2) SQL for one request (measured:
 * 3,070 executions including 2,805 `execution_snapshots` reads for one 50-task group).
 *
 * A scope lives exactly as long as one synchronous read: `withReadScope` installs it, the read runs, and the scope is
 * dropped in `finally`. Nothing is cached across requests, so no invalidation is needed. A write that opens a
 * transaction inside a read (`invalidateReadScope`) drops the scope first, so a memo can never hide it. Nesting reuses
 * the outer scope.
 *
 * Keys that carry their own supplied canonical records are memoized per map identity: the same map in the same read
 * yields the same records, and a batch that is missing a hash still refuses exactly as it would without the memo.
 */
export interface ReadScope {
  readonly authorities: Map<string, unknown>;
  readonly plans: Map<string, ArchivedPlanAuthority>;
  readonly proposals: Map<string, BudgetProposalRecord>;
  /** Verified canonical-record bytes by hash (`execution_snapshots`), so one request hashes each record once. */
  readonly records: Map<string, string>;
  readonly plansByRecords: WeakMap<ReadonlyMap<string, string>, Map<string, ArchivedPlanAuthority>>;
  readonly proposalsByRecords: WeakMap<ReadonlyMap<string, string>, Map<string, BudgetProposalRecord>>;
}
const scopes = new WeakMap<ControlStore, ReadScope>();
let active: ReadScope | undefined;

/** The scope wrapping this store's read, or undefined when the read is not scoped (compute everything). */
export function readScopeOf(store: ControlStore): ReadScope | undefined {
  return active !== undefined && scopes.get(store) === active ? active : undefined;
}

export function withReadScope<T>(store: ControlStore, read: () => T): T {
  if (readScopeOf(store) !== undefined) return read();
  const scope: ReadScope = {
    authorities: new Map(), plans: new Map(), proposals: new Map(), records: new Map(),
    plansByRecords: new WeakMap(), proposalsByRecords: new WeakMap(),
  };
  scopes.set(store, scope);
  active = scope;
  try {
    return read();
  } finally {
    active = undefined;
    scopes.delete(store);
  }
}

/**
 * Drop any scope this store is serving, so a write that slips inside a read can never be hidden by a memo taken
 * before it. `ControlStore.transaction` calls this before its `BEGIN IMMEDIATE`; reads outside a transaction keep
 * their entries. A later read in the same outer scope simply recomputes.
 */
export function invalidateReadScope(store: ControlStore): void {
  if (active !== undefined && scopes.get(store) === active) { active = undefined; scopes.delete(store); }
}

/** Memoize one value for the current read, or compute it when no scope wraps this read. */
export function memoized<T>(store: ControlStore, kind: "authorities" | "plans" | "proposals" | "records", key: string, compute: () => T): T {
  const scope = readScopeOf(store);
  if (scope === undefined) return compute();
  const map = scope[kind] as unknown as Map<string, T>;
  const hit = map.get(key);
  if (hit !== undefined) return hit;
  const value = compute();
  map.set(key, value);
  return value;
}

/** Memoize one value derived from a caller-supplied canonical-record batch, per batch identity. */
export function memoizedForRecords<T>(store: ControlStore, kind: "plansByRecords" | "proposalsByRecords",
  records: ReadonlyMap<string, string>, key: string, compute: () => T): T {
  const scope = readScopeOf(store);
  if (scope === undefined) return compute();
  const holder = scope[kind] as unknown as WeakMap<ReadonlyMap<string, string>, Map<string, T>>;
  let map = holder.get(records);
  if (map === undefined) { map = new Map<string, T>(); holder.set(records, map); }
  const hit = map.get(key);
  if (hit !== undefined) return hit;
  const value = compute();
  map.set(key, value);
  return value;
}