/**
 * The read scope keys its WeakMap on the store instance; it needs no field of it, so it names the shape structurally
 * and imports nothing. Importing `ControlStore` here (even type-only) put `readScope -> store -> readScope` in the
 * import gate's cycle graph; a structural key removes the edge.
 */
export type ScopeOwner = object;

// Only the store's read-only SQLite transaction assigns a snapshot token. An ordinary read scope
// can span multiple autocommit reads or transactions and cannot certify a common SQLite view.
const snapshots = new WeakMap<ScopeOwner, object>();

export function readSnapshotOf(store: ScopeOwner): object | undefined {
  return snapshots.get(store);
}

export function withReadSnapshot<T>(store: ScopeOwner, read: () => T): T {
  snapshots.set(store, {});
  try { return read(); }
  finally { snapshots.delete(store); }
}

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
 * This module imports nothing but the `ControlStore` type, so it is a leaf: any module may depend on it without adding
 * a cyclic edge to the import graph (the store itself calls `invalidateReadScope`).
 */
export interface ReadScope {
  /** Decoded group authority by id (`queries.ts` `readGroupAuthority`). */
  readonly authorities: Map<string, unknown>;
  /** Archived plan authority by id (`queries.ts` `readArchivedPlan`). */
  readonly plans: Map<string, unknown>;
  /** Budget proposal record by id (`queries.ts` `readBudgetProposal`). */
  readonly proposals: Map<string, unknown>;
  /** Verified canonical-record bytes by hash (`execution_snapshots`), so one request hashes each record once. */
  readonly records: Map<string, string>;
  /** Decoded, validated group bodies by id, so one request parses a group once. */
  readonly groups: Map<string, unknown>;
  /** Raw stored group body text by id, so the detail and authority readers read the row once per request. */
  readonly groupBodies: Map<string, string>;
  /**
   * A stored body's parsed JSON, keyed by the raw text: two readers of one group (`controlViews.ts`'s validated body and
   * `queries.ts`'s authority) parse the same bytes with their own schemas, and only the parse is shared (#644 S4;
   * measured: 2 parses per group, 16 for an 8-group summary).
   */
  readonly parsedGroups: Map<string, unknown>;
  /** Plan/proposal records derived from a caller-supplied canonical-record batch, per batch identity. */
  readonly byRecords: WeakMap<ReadonlyMap<string, string>, Map<string, unknown>>;
  /** One group-wide execution validation per synchronous read (#644): the acceptance union maps it over every task. */
  readonly executions: Map<string, unknown>;
  /** Shared funding inputs and answers for parked groups in one synchronous read. */
  readonly funding: Map<string, unknown>;
}
const scopes = new WeakMap<ScopeOwner, ReadScope>();
let active: ReadScope | undefined;

/** The scope wrapping this store's read, or undefined when the read is not scoped (compute everything). */
export function readScopeOf(store: ScopeOwner): ReadScope | undefined {
  return active !== undefined && scopes.get(store) === active ? active : undefined;
}

export function withReadScope<T>(store: ScopeOwner, read: () => T): T {
  if (readScopeOf(store) !== undefined) return read();
  const scope: ReadScope = {
    authorities: new Map(), plans: new Map(), proposals: new Map(), records: new Map(),
    groups: new Map(), groupBodies: new Map(), parsedGroups: new Map(), byRecords: new WeakMap(), executions: new Map(), funding: new Map(),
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
export function invalidateReadScope(store: ScopeOwner): void {
  if (active !== undefined && scopes.get(store) === active) { active = undefined; scopes.delete(store); }
}

/** Memoize one value for the current read, or compute it when no scope wraps this read. */
export function memoized<T>(store: ScopeOwner, table: "authorities" | "plans" | "proposals" | "records" | "groups" | "groupBodies" | "parsedGroups" | "executions" | "funding", key: string, compute: () => T): T {
  const scope = readScopeOf(store);
  if (scope === undefined) return compute();
  const map = scope[table] as unknown as Map<string, T>;
  const hit = map.get(key);
  if (hit !== undefined) return hit;
  const value = compute();
  map.set(key, value);
  return value;
}

/**
 * The parsed JSON of one stored group body, shared by every reader of that group in one read (#644 S4).
 * `controlViews.ts` reads the body through the detail schema and `queries.ts` through the authority schema; they parse
 * the same bytes. Only `JSON.parse` is shared — each reader still validates its own schema. A parse error throws, so it
 * is never cached.
 */
export function parsedGroupBody<T>(store: ScopeOwner, groupId: string, parse: () => T): T {
  return memoized(store, "parsedGroups", groupId, parse);
}

/** Memoize one value derived from a caller-supplied canonical-record batch, per batch identity. */
export function memoizedForRecords<T>(store: ScopeOwner, namespace: "plans" | "proposals", records: ReadonlyMap<string, string>, key: string, compute: () => T): T {
  const scope = readScopeOf(store);
  if (scope === undefined) return compute();
  const holder = scope.byRecords;
  let bucket = holder.get(records);
  if (bucket === undefined) { bucket = new Map<string, unknown>(); holder.set(records, bucket); }
  const composite = `${namespace}\0${key}`;
  const hit = bucket.get(composite);
  if (hit !== undefined) return hit as T;
  const value = compute();
  bucket.set(composite, value);
  return value;
}