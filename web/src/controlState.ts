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
import type { CommandSuccessV1, ControlSummaryV1, GroupSummaryV1, GroupViewV1, RecoveryViewV1 } from "./controlTypes.js";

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

/** Where a refusal is shown (spec 2026-10-08 §2.2(d)). */
export type RefusalPlace = "group" | "import" | "panel";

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
}

export type ControlClientEvent =
  | { type: "summary"; value: ControlSummaryV1; partial?: boolean }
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
  return {
    schema: "orca-control-summary-v1",
    epoch: state.epoch ?? "",
    changeSeq: state.changeSeq,
    resetRequired: state.resetRequired,
    dispatchBlocked: state.dispatchBlocked,
    groups: Object.values(state.groups),
    ...(Object.keys(state.unreadable).length === 0 ? {} : { unreadable: Object.values(state.unreadable) }),
  };
}

function purged(state: ControlClientState, epoch: string): ControlClientState {
  return { ...state, epoch, groups: {}, unreadable: {}, canonical: {}, recovery: null, refetchRequired: true };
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
  const canonical = purge || gap ? {} : event.partial ? base.canonical : withoutStale(base.canonical, value.groups);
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
    groups: purge || !event.partial ? summaries(value.groups) : without({ ...base.groups, ...summaries(value.groups) }, unreadable),
    // Issue 94: moved the same way; a group is in one list or the other, never both.
    unreadable: purge || !event.partial ? { ...unreadable } : without({ ...base.unreadable, ...unreadable }, summaries(value.groups)),
    canonical,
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
