/**
 * Task 9: the browser's entire control state, as a pure reducer.
 *
 * The client owns no execution authority: nothing here advances a group's state,
 * revision or budget. Every fact comes from a server read (summary, group,
 * recovery), and a command's only client-visible effect is the id it is waiting
 * on. What survives a purge is deliberately split: canonical caches are the
 * server's truth under an epoch, so an epoch change or a `resetRequired` answer
 * voids them; a typed draft and an unresolved command id are the person's own
 * context, so they are kept and re-sent or looked up after the reload.
 */
import type { CommandSuccessV1, ControlSummaryV1, GroupSummaryV1, GroupViewV1, OpenGroupsV1, RecoveryViewV1, TerminalCountV1 } from "./controlTypes.js";

/**
 * #646e spec §3 item 5: the 2 s tick reads the open groups only (`/api/control/open-groups`), terminal groups load while a
 * surface shows them, and their counts come from the server's `terminalCounts`. Off restores the `/summary` tick, kept as
 * the rollback for one release; a client constant, not a setting.
 */
export const OPEN_READ = true;

export interface UncertainCommand {
  groupId: string;
  commandId: string;
  /** Known original intent only; legacy entries may have neither field. */
  verb?: string;
  payload?: unknown;
  parked?: true;
  dismissed?: boolean;
  reason?: "group-missing";
  lookupRefusal?: ControlRefusal;
  /**
   * Spec 2026-10-08 §2.2(d): an import's group exists only if the import succeeded, so its lookup's answer belongs to the
   * import form and its group is read only after a success. Kept across a reload with the rest of the entry.
   */
  importPlan?: true;
}

/** A refusal as the server answered it. `status` is null when no answer arrived at all. */
export interface ControlRefusal {
  status: number | null;
  code: string;
  message: string;
  commandRevision: number | null;
}


export interface ControlClientState {
  epoch: string | null;
  changeSeq: number;
  resetRequired: boolean;
  /** The caches were voided; the visible groups must be re-read before another command. */
  refetchRequired: boolean;
  dispatchBlocked: boolean;
  groups: Record<string, GroupSummaryV1>;
  /** Issue 94: groups the server could not summarise (stored body does not parse), by id, as the server listed them. */
  unreadable: Record<string, NonNullable<ControlSummaryV1["unreadable"]>[number]>;
  canonical: Record<string, GroupViewV1>;
  recovery: RecoveryViewV1 | null;
  drafts: Record<string, string>;
  uncertainCommandIds: UncertainCommand[];
  /** Spec 2026-10-08 §2.2(d): each group's last refusal, shown at the top of its view until a later success of that group. */
  refusals: Record<string, ControlRefusal>;
  /** Review-exit spec 2026-11-05 §3.4 (D4): a start answered queued-for-slot, by group: how many groups go first. */
  startQueued?: Record<string, number>;
  /** The last import's refusal, shown in the import form until an import succeeds. */
  importRefusal: ControlRefusal | null;
  /** A refusal that belongs to no group and no import (a poll, the agents table, a repository's settings): the panel's own line. */
  panelRefusal: ControlRefusal | null;
  /** Open-deltas spec §5.1: the open read's cursor is (epoch, generation, changeSeq); null until a first open answer. */
  generation?: number | null;
  /**
   * #646e spec §3 item 3: terminal groups a surface loaded (history pages, or a by-id read), never counted (item 2). An id
   * seen open leaves it (§7.7: open wins over terminal).
   */
  terminal?: Record<string, GroupSummaryV1>;
  terminalUnreadable?: Record<string, NonNullable<ControlSummaryV1["unreadable"]>[number]>;
  /** #646e spec §3 item 2: the server's terminal counts as of the cursor; replaced whenever an answer carries them. */
  terminalCounts?: TerminalCountV1[];
  /**
   * The ids the last applied answer took out of this client's open map (removed, or missing from a reset). A shown terminal
   * surface reads each by id into the terminal map -- O(changed) -- instead of walking the history again (review 2).
   * A new array only when something left; ids the client never held open (a terminal group rewritten) are not in it.
   */
  departed?: readonly string[];
  acceptedHistory?: readonly AcceptedHistoryChange[];
}

interface AcceptedHistoryChange { owner: object; change: import("./taskHistory.js").OpenHistoryChange }

export type ControlClientEvent =
  | { type: "summary"; value: ControlSummaryV1; partial?: boolean }
  // #646e spec §7.7: its own event, so reduceSummary's purge path is not reused. `keep`: the selected or displayed ids,
  // whose canonical views are never pruned.
  | { type: "open-summary"; value: OpenGroupsV1; keep?: readonly (string | null)[]; historyOwner?: object }
  | { type: "history-consumed"; through: AcceptedHistoryChange }
  // #646e spec §3 item 3: terminal groups read by a history walk (`complete`: the whole set) or by id.
  | { type: "terminal-groups"; epoch: string; groups: readonly GroupSummaryV1[]; unreadable?: NonNullable<ControlSummaryV1["unreadable"]>; complete: boolean }
  | { type: "group"; value: GroupViewV1 }
  | { type: "group-read-failed"; groupId: string; value: ControlRefusal }
  | { type: "recovery"; value: RecoveryViewV1 }
  | { type: "draft"; key: string; text: string }
  | { type: "command-uncertain"; value: UncertainCommand }
  | { type: "command-resolved"; value: UncertainCommand }
  | { type: "command-parked"; value: UncertainCommand; reason: "group-missing" }
  | { type: "command-dismissed"; value: UncertainCommand }
  | { type: "command-resumed"; value: UncertainCommand }
  | { type: "command-lookup-failed"; value: UncertainCommand; refusal: ControlRefusal }
  // groupId on a panel refusal is the scope a revision conflict voids (e.g. @repository:<id>), never where it is shown.
  | { type: "refusal"; place: "group"; groupId: string; value: ControlRefusal }
  | { type: "refusal"; place: "import" | "panel"; groupId: string | null; value: ControlRefusal }
  | { type: "command-succeeded"; place: "group" | "import"; groupId: string }
  | { type: "start-queued"; groupId: string; ahead: number };

/** Review-exit spec 2026-11-05 §3.4 (D4): the event a successful answer brings when it queued the start at the cap; else null. */
export function startQueuedEvent(groupId: string, status: number, body: unknown): ControlClientEvent | null {
  if (status >= 400) return null;
  const result = (body as CommandSuccessV1 | null)?.result;
  return result?.kind === "queued-for-slot" ? { type: "start-queued", groupId, ahead: result.ahead } : null;
}

/**
 * #548/#617 (CLI parity): `apply-parallel --all` drops what it can and keeps the edges the requirement's Delivery order or
 * the draft's unit graph needs, answering them as `keptForDelivery` -- the CLI printed them, the panel did not. The kept
 * edges a successful answer carries, for the draft it made; else null.
 */
export interface KeptForDelivery { groupId: string; nextDraftNo: number; edges: Array<{ before: string; after: string; reasons: string[] }> }
export function keptForDeliveryOf(groupId: string, status: number, body: unknown): KeptForDelivery | null {
  if (status >= 400) return null;
  const result = (body as CommandSuccessV1 | null)?.result;
  return result?.kind === "requirement-draft-edited" && result.keptForDelivery !== undefined && result.keptForDelivery.length > 0
    ? { groupId, nextDraftNo: result.nextDraftNo, edges: result.keptForDelivery } : null;
}

export function initialControlState(): ControlClientState {
  return {
    epoch: null, changeSeq: 0, resetRequired: false, refetchRequired: false, dispatchBlocked: false,
    groups: {}, unreadable: {}, canonical: {}, recovery: null, drafts: {}, uncertainCommandIds: [], refusals: {}, importRefusal: null, panelRefusal: null,
  };
}

/**
 * The page's summary line: the client's projection of the server's own DTO. Only
 * rendered once a first answer has arrived, so `epoch` is never actually empty.
 */
export function summaryView(state: ControlClientState): ControlSummaryV1 {
  // #646e spec §3 item 4: the lists see open ∪ terminal, open first. A terminal unreadable alert is listed only once a
  // terminal surface has loaded it (§7.1: it no longer shows on the open list while no terminal surface is open).
  return {
    schema: "orca-control-summary-v1",
    epoch: state.epoch ?? "",
    changeSeq: state.changeSeq,
    resetRequired: state.resetRequired,
    dispatchBlocked: state.dispatchBlocked,
    ...listsOf(state),
  };
}

/** Review 3: the merged lists, built once per pair of map identities (an empty tick keeps the maps, so it rebuilds nothing). */
const listCache = new WeakMap<object, { terminal: object | undefined; unreadable: object; terminalUnreadable: object | undefined; lists: Pick<ControlSummaryV1, "groups" | "unreadable"> }>();
function listsOf(state: ControlClientState): Pick<ControlSummaryV1, "groups" | "unreadable"> {
  const hit = listCache.get(state.groups);
  if (hit !== undefined && hit.terminal === state.terminal && hit.unreadable === state.unreadable && hit.terminalUnreadable === state.terminalUnreadable) return hit.lists;
  const unreadable = { ...state.terminalUnreadable, ...state.unreadable };
  const lists = {
    groups: Object.values({ ...without(state.terminal ?? {}, state.groups), ...state.groups }),
    ...(Object.keys(unreadable).length === 0 ? {} : { unreadable: Object.values(unreadable) }),
  };
  listCache.set(state.groups, { terminal: state.terminal, unreadable: state.unreadable, terminalUnreadable: state.terminalUnreadable, lists });
  return lists;
}

/**
 * #646e spec §3 item 4: a group's summary as the page holds it -- open, else terminal, else the summary of its canonical
 * view (a by-id read). Undefined: the caller reads it by id (an effect or an async path, never a render).
 */
export function groupSummaryOf(state: ControlClientState, groupId: string): GroupSummaryV1 | undefined {
  return state.groups[groupId] ?? state.terminal?.[groupId] ?? state.canonical[groupId]?.summary;
}

function purged(state: ControlClientState, epoch: string): ControlClientState {
  return {
    ...state, epoch, groups: {}, unreadable: {}, canonical: {}, recovery: null, refetchRequired: true,
    // The open read's own fields exist only once it answered; the `/summary` state keeps its shape.
    ...(state.generation === undefined ? {} : { generation: null, terminal: {}, terminalUnreadable: {}, terminalCounts: undefined }),
  };
}

function keyOf(command: UncertainCommand): string {
  return `${command.groupId}\0${command.commandId}`;
}

function summaries(values: readonly GroupSummaryV1[]): Record<string, GroupSummaryV1> {
  return Object.fromEntries(values.map((value) => [value.groupId, value]));
}

function without<T>(entries: Record<string, T>, drop: Record<string, unknown>): Record<string, T> {
  return Object.fromEntries(Object.entries(entries).filter(([groupId]) => !(groupId in drop)));
}

/** Review 3: `entries` without the listed ids -- the same object when none of them is there. */
function withoutIds<T>(entries: Record<string, T>, ids: Iterable<string>): Record<string, T> {
  let next: Record<string, T> | null = null;
  for (const id of ids) {
    if (!(id in (next ?? entries))) continue;
    next ??= { ...entries };
    delete next[id];
  }
  return next ?? entries;
}

function withoutStale(canonical: Record<string, GroupViewV1>, listed: readonly GroupSummaryV1[]): Record<string, GroupViewV1> {
  const present = new Set(listed.map((value) => value.groupId));
  return Object.fromEntries(Object.entries(canonical).filter(([groupId]) => present.has(groupId)));
}

function reduceSummary(state: ControlClientState, event: Extract<ControlClientEvent, { type: "summary" }>): ControlClientState {
  const value = event.value;
  // The server answers every complete read with `resetRequired: true` (web-recoverable-control spec §3.2), so the
  // complete summary the refetch mark asked for is the reset itself, not a reason for another one: taking it as one
  // voided the cache on every tick, forever, and unmounted the whole control panel each time.
  const reread = event.partial !== true && state.refetchRequired;
  const purge = (state.epoch !== null && state.epoch !== value.epoch) || (value.resetRequired && !reread);
  if (!purge && value.changeSeq < state.changeSeq) return state;
  // A `sinceChangeSeq` answer lists every group that moved after N however far changeSeq went, and the server
  // itself says resetRequired when it can no longer tell; a jump past N + 1 there is a busy group, not a gap.
  const gap = !purge && !reread && event.partial !== true && value.changeSeq > state.changeSeq + 1;
  const base = purge ? purged(state, value.epoch) : { ...state, epoch: value.epoch };
  // #670 orphan GC: a delta names groups that no longer exist; they leave every map.
  const deleted = Object.fromEntries((value.deletedGroupIds ?? []).map((groupId) => [groupId, true]));
  const canonicalKept = purge || gap ? {} : event.partial ? base.canonical : withoutStale(base.canonical, value.groups);
  const canonical = without(canonicalKept, deleted);
  const unreadable = Object.fromEntries((value.unreadable ?? []).map((row) => [row.groupId, row]));
  return {
    ...base,
    changeSeq: value.changeSeq,
    resetRequired: value.resetRequired,
    dispatchBlocked: value.dispatchBlocked,
    // Only a complete summary that itself neither purged nor gapped shows the projection whole again; a partial
    // one lists only what moved, so it cannot lift the mark.
    refetchRequired: purge || gap || (event.partial === true && base.refetchRequired),
    // A complete summary lists every group there is; a `sinceChangeSeq` answer lists
    // only the ones that moved, so the rest of the cache has to stay.
    groups: purge || !event.partial ? summaries(value.groups) : without(without({ ...base.groups, ...summaries(value.groups) }, unreadable), deleted),
    // Issue 94: moved the same way; a group is in one list or the other, never both.
    unreadable: purge || !event.partial ? { ...unreadable } : without(without({ ...base.unreadable, ...unreadable }, summaries(value.groups)), deleted),
    canonical,
  };
}

/**
 * #646e spec §7.7: prunes a canonical view only for an id that left the open set (removed, or missing from a reset), is not
 * open, is not in the terminal map, and is not the selected or displayed one. An epoch change purges as before.
 */
function withoutLeft(canonical: Record<string, GroupViewV1>, left: ReadonlySet<string>, open: Record<string, unknown>, terminal: Record<string, unknown>,
  keep: readonly (string | null)[]): Record<string, GroupViewV1> {
  const drop = new Set([...left].filter((groupId) => groupId in canonical && !(groupId in open) && !(groupId in terminal) && !keep.includes(groupId)));
  return drop.size === 0 ? canonical : Object.fromEntries(Object.entries(canonical).filter(([groupId]) => !drop.has(groupId)));
}

/**
 * Open-deltas spec §5: a reset of this epoch is applied only at or past the client's (generation, changeSeq); a delta only
 * when its `since` is the client's cursor, generation included. Anything else is a stale or overlapping tick and is
 * dropped whole, its counts too; the next tick asks again from the current cursor, so nothing is lost.
 */
function reduceOpenSummary(state: ControlClientState, event: Extract<ControlClientEvent, { type: "open-summary" }>): ControlClientState {
  const value = event.value;
  const epochChanged = state.epoch !== null && state.epoch !== value.epoch;
  const generation = state.generation ?? null;
  if (!value.resetRequired) {
    // A delta answers a cursor: another epoch's cannot apply here (it purges, and the next cold tick resets), nor can one
    // that is not this client's cursor.
    if (epochChanged) return purged(state, value.epoch);
    if (generation === null || value.since === null || value.since.generation !== generation || value.since.changeSeq !== state.changeSeq) return state;
  } else if (!epochChanged && generation !== null
    && (value.generation < generation || (value.generation === generation && value.changeSeq < state.changeSeq))) return state;
  const cursor = { changeSeq: value.changeSeq, generation: value.generation, resetRequired: false, dispatchBlocked: value.dispatchBlocked,
    terminalCounts: value.terminalCounts ?? state.terminalCounts };
  // Review 3: an empty delta (the steady tick) moves the cursor only; every map keeps its identity.
  const deletedIds = value.deletedGroupIds ?? [];
  if (!value.resetRequired && value.groups.length === 0 && (value.unreadable ?? []).length === 0 && value.removedGroupIds.length === 0 && deletedIds.length === 0) {
    return { ...state, ...cursor, refetchRequired: state.refetchRequired };
  }
  const base = epochChanged ? purged(state, value.epoch) : { ...state, epoch: value.epoch };
  const listed = summaries(value.groups);
  const unreadable = Object.fromEntries((value.unreadable ?? []).map((row) => [row.groupId, row]));
  const left = new Set([...value.removedGroupIds, ...deletedIds]);
  let groups: Record<string, GroupSummaryV1>, unread: ControlClientState["unreadable"];
  if (value.resetRequired) {
    // A reset replaces the open map only (detail caches stay). §7.7: the client diffs consecutive open sets, which also
    // catches a raw write the journal never saw.
    groups = listed;
    unread = { ...unreadable };
    for (const groupId of [...Object.keys(base.groups), ...Object.keys(base.unreadable)]) if (!(groupId in groups) && !(groupId in unread)) left.add(groupId);
  } else {
    // Merged as the summary delta does (an id is in one list or the other, never both); removed ids leave both.
    const removed = Object.fromEntries(value.removedGroupIds.map((groupId) => [groupId, true]));
    groups = without(without({ ...base.groups, ...listed }, unreadable), removed);
    unread = without(without({ ...base.unreadable, ...unreadable }, listed), removed);
  }
  // Open wins over terminal: an id seen open leaves the terminal map (only the listed ids are looked at).
  const seenOpen = [...Object.keys(listed), ...Object.keys(unreadable)];
  // #670 orphan GC: a deleted group leaves the terminal maps and the detail cache too (it has no row left to read).
  const terminal = withoutIds(base.terminal ?? {}, [...seenOpen, ...deletedIds]);
  // Review 2: only an id this client held open has departed; a terminal group rewritten (in removedGroupIds, never open
  // here) moves nothing.
  const departed = [...left].filter((groupId) => (groupId in base.groups || groupId in base.unreadable) && !(groupId in groups) && !(groupId in unread));
  return {
    ...base,
    changeSeq: value.changeSeq,
    generation: value.generation,
    // An applied open reset voids no cache (§3 item 1), so nothing is left to re-read: the page does not say one is required.
    resetRequired: false,
    dispatchBlocked: value.dispatchBlocked,
    // A reset is the whole open set, so it lifts the mark -- except the one that changed the epoch (as reduceSummary does).
    refetchRequired: epochChanged || (base.refetchRequired && !value.resetRequired),
    groups,
    unreadable: unread,
    canonical: withoutIds(withoutLeft(base.canonical, left, { ...groups, ...unread }, terminal, event.keep ?? []), deletedIds),
    terminal,
    terminalUnreadable: withoutIds(base.terminalUnreadable ?? {}, [...seenOpen, ...deletedIds]),
    terminalCounts: value.terminalCounts ?? base.terminalCounts,
    departed: departed.length === 0 ? base.departed : departed,
  };
}

/**
 * #646e spec §3 item 3: a walk's pages merge as they come; the complete walk replaces the map, keeping what a by-id read
 * added meanwhile (its view is in the canonical cache). Open wins.
 */
function reduceTerminalGroups(state: ControlClientState, event: Extract<ControlClientEvent, { type: "terminal-groups" }>): ControlClientState {
  if (state.epoch !== event.epoch) return state;
  const open = { ...state.groups, ...state.unreadable };
  const groups = without(summaries(event.groups.filter((group) => group.archived === true)), open);
  const unreadable = without(Object.fromEntries((event.unreadable ?? []).map((row) => [row.groupId, row])), open);
  const readById = Object.fromEntries(Object.entries(state.terminal ?? {}).filter(([groupId]) => groupId in state.canonical));
  return {
    ...state,
    terminal: event.complete ? { ...readById, ...groups } : { ...state.terminal, ...groups },
    terminalUnreadable: event.complete ? unreadable : { ...state.terminalUnreadable, ...unreadable },
  };
}

function reduceGroup(state: ControlClientState, value: GroupViewV1): ControlClientState {
  if (state.epoch !== null && state.epoch !== value.epoch) return purged(state, value.epoch);
  const cached = state.canonical[value.summary.groupId];
  if (cached && cached.changeSeq > value.changeSeq) return state;
  return { ...state, canonical: { ...state.canonical, [value.summary.groupId]: value } };
}

function reduceRecovery(state: ControlClientState, value: RecoveryViewV1): ControlClientState {
  // Project filtering spec §11 R1: a recovery view of a new epoch voids the caches like any epoch change, but it is
  // itself the new epoch's truth, so it is kept: its blockers stay visible, non-actionable until the complete re-read.
  if (state.epoch !== null && state.epoch !== value.epoch) return { ...purged(state, value.epoch), recovery: value, dispatchBlocked: value.dispatchBlocked };
  return { ...state, recovery: value, dispatchBlocked: value.dispatchBlocked };
}

export function reduceControlState(state: ControlClientState, event: ControlClientEvent): ControlClientState {
  switch (event.type) {
    case "summary":
      return reduceSummary(state, event);
    case "open-summary": {
      const next = reduceOpenSummary(state, event);
      const value = event.value;
      if (event.historyOwner === undefined || next === state || next.generation !== value.generation) return next;
      const same = next.epoch === state.epoch && next.generation === state.generation && next.changeSeq === state.changeSeq;
      if (same && (value.resetRequired || (value.groups.length + (value.unreadable?.length ?? 0) + value.removedGroupIds.length === 0))) return next;
      // An effect may see multiple admitted snapshots in one React commit. Keep the entire unconsumed prefix.
      return { ...next, acceptedHistory: [...(next.acceptedHistory ?? []), { owner: event.historyOwner, change: {
        epoch: value.epoch, generation: value.generation, changeSeq: value.changeSeq, reset: value.resetRequired,
        openIds: [...value.groups.map(row => row.groupId), ...(value.unreadable ?? []).map(row => row.groupId)],
        nonOpenIds: value.removedGroupIds,
      } }] };
    }
    case "history-consumed": {
      const at = state.acceptedHistory?.indexOf(event.through) ?? -1;
      return at < 0 ? state : { ...state, acceptedHistory: state.acceptedHistory!.slice(at + 1) };
    }
    case "terminal-groups":
      return reduceTerminalGroups(state, event);
    case "group":
      return reduceGroup(state, event.value);
    case "group-read-failed":
      // A failed re-read can explain why the detail is unavailable, but not replace its command outcome.
      return Object.hasOwn(state.refusals, event.groupId)
        ? { ...state, panelRefusal: event.value }
        : reduceControlState(state, { type: "refusal", place: "group", groupId: event.groupId, value: event.value });
    case "recovery":
      return reduceRecovery(state, event.value);
    case "draft": {
      const drafts = { ...state.drafts };
      if (event.text === "") delete drafts[event.key];
      else drafts[event.key] = event.text;
      return { ...state, drafts };
    }
    case "command-uncertain":
      return state.uncertainCommandIds.some((command) => keyOf(command) === keyOf(event.value))
        ? state
        : { ...state, uncertainCommandIds: [...state.uncertainCommandIds, event.value] };
    case "command-resolved":
      return { ...state, uncertainCommandIds: state.uncertainCommandIds.filter((command) => keyOf(command) !== keyOf(event.value)) };
    case "command-parked":
      return { ...state, uncertainCommandIds: state.uncertainCommandIds.map((command) => {
        if (keyOf(command) !== keyOf(event.value)) return command;
        const { lookupRefusal: _lookupRefusal, ...original } = command;
        return { ...original, parked: true, dismissed: command.dismissed === true, reason: event.reason };
      }) };
    case "command-dismissed":
      return { ...state, uncertainCommandIds: state.uncertainCommandIds.map((command) => keyOf(command) === keyOf(event.value)
        ? { ...command, dismissed: true } : command) };
    case "command-resumed":
      return { ...state, uncertainCommandIds: state.uncertainCommandIds.map((command) => {
        if (keyOf(command) !== keyOf(event.value)) return command;
        const { parked: _parked, dismissed: _dismissed, reason: _reason, lookupRefusal: _lookupRefusal, ...original } = command;
        return original;
      }) };
    case "command-lookup-failed":
      return { ...state, uncertainCommandIds: state.uncertainCommandIds.map((command) => keyOf(command) === keyOf(event.value)
        ? { ...command, lookupRefusal: event.refusal } : command) };
    case "refusal": {
      const next: ControlClientState = event.place === "group"
        ? { ...state, refusals: { ...state.refusals, [event.groupId]: event.value } }
        : event.place === "import" ? { ...state, importRefusal: event.value } : { ...state, panelRefusal: event.value };
      // Another tab committed first: the cached revision is the server's older self, so
      // the only safe move is to drop it and re-read before offering the command again.
      if (event.value.code !== "revision-conflict" || event.groupId === null) return next;
      const canonical = { ...next.canonical };
      delete canonical[event.groupId];
      return { ...next, canonical, refetchRequired: true };
    }
    case "command-succeeded": {
      if (event.place === "import") return { ...state, importRefusal: null };
      // A later success of the group replaces its queued line (start-queued sets it again when that answer is one).
      const queued = state.startQueued !== undefined && Object.prototype.hasOwnProperty.call(state.startQueued, event.groupId);
      const next = queued ? { ...state, startQueued: Object.fromEntries(Object.entries(state.startQueued!).filter(([id]) => id !== event.groupId)) } : state;
      if (!Object.prototype.hasOwnProperty.call(state.refusals, event.groupId)) return next;
      const refusals = { ...state.refusals };
      delete refusals[event.groupId];
      return { ...next, refusals };
    }
    case "start-queued":
      return { ...state, startQueued: { ...state.startQueued, [event.groupId]: event.ahead } };
  }
}
