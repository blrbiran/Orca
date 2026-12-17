import { TASK_HISTORY_EXACT_LIMIT, type TaskHistoryCard, type TaskHistoryDiagnostic, type TaskHistoryScope, type TaskHistoryV1 } from "../../src/contracts/taskHistoryProtocol.js";
import { controlFailureFrom, fetchTaskHistory, STALE_CONTROL_READ } from "./controlApi.js";
import type { ControlRefusal } from "./controlState.js";
import i18n from "./i18n.js";

export type TaskHistorySource = Pick<TaskHistoryV1, "epoch" | "generation" | "changeSeq">;
export interface OpenHistoryChange extends TaskHistorySource {
  reset: boolean;
  openIds: readonly string[];
  nonOpenIds: readonly string[];
}
export interface TaskHistorySnapshot {
  cards: readonly TaskHistoryCard[];
  unreadable: readonly TaskHistoryDiagnostic[];
  exhausted: boolean;
  pending: boolean;
  pageError: ControlRefusal | null;
  exactError: ControlRefusal | null;
}

type Row = TaskHistoryCard | TaskHistoryDiagnostic;
type Ticket = { floor: number };
const maxRestarts = 3;
const sameBoundary = (a: TaskHistorySource, b: TaskHistorySource): boolean => a.epoch === b.epoch && a.generation === b.generation;
const problem = (code: string, message: string): ControlRefusal => ({ code, message, status: null, commandRevision: null });

/** One chosen Tasks scope. React consumes snapshots; lifetime, cursor and ID tickets never depend on render cadence. */
export class TaskHistoryOpening {
  private readonly rows = new Map<string, Row>();
  private readonly keys: string[] = []; // Public IDs are ASCII: ordinary string order equals the route's SQLite BINARY order.
  private readonly touched = new Set<string>();
  private readonly pending = new Map<string, Ticket>();
  private source: TaskHistorySource;
  private startSeq: number;
  private cached: TaskHistorySnapshot | undefined;
  private cursor: string | null = null;
  private exhausted = false;
  private waitingForSource = false;
  private retired = false;
  private restarts = 0;
  private page: AbortController | undefined;
  private exact: AbortController | undefined;
  private pageError: ControlRefusal | null = null;
  private exactError: ControlRefusal | null = null;

  constructor(readonly scope: TaskHistoryScope, source: TaskHistorySource, private readonly changed: () => void,
    private readonly read: typeof fetchTaskHistory = fetchTaskHistory, private readonly owns: () => boolean = () => true,
    private readonly isOpen: (id: string) => boolean = () => false) {
    this.source = source;
    this.startSeq = source.changeSeq;
  }

  snapshot(): TaskHistorySnapshot {
    if (this.cached !== undefined) return this.cached;
    const cards: TaskHistoryCard[] = [], unreadable: TaskHistoryDiagnostic[] = [];
    for (const id of this.keys) {
      const row = this.rows.get(id)!;
      if ("storedState" in row) cards.push(row); else unreadable.push(row);
    }
    return this.cached = { cards, unreadable, exhausted: this.exhausted, pending: this.pending.size > 0, pageError: this.pageError, exactError: this.exactError };
  }

  private publish(): void { this.cached = undefined; this.changed(); }
  private active(): boolean { return !this.retired && this.owns(); }
  private index(id: string): number {
    let lo = 0, hi = this.keys.length;
    while (lo < hi) {
      const mid = lo + Math.floor((hi - lo) / 2);
      if (this.keys[mid]! < id) lo = mid + 1; else hi = mid;
    }
    return lo;
  }
  private put(id: string, row: Row | undefined): void {
    if (row !== undefined && this.isOpen(id)) return;
    const had = this.rows.has(id);
    if (row === undefined) {
      if (had) { this.rows.delete(id); this.keys.splice(this.index(id), 1); }
    } else {
      if (!had) {
        if (this.keys.length === 0 || this.keys[this.keys.length - 1]! < id) this.keys.push(id);
        else this.keys.splice(this.index(id), 0, id);
      }
      this.rows.set(id, row);
    }
  }

  private clearWalk(): void {
    this.page?.abort();
    this.page = undefined;
    this.cursor = null;
    this.exhausted = false;
    this.startSeq = this.source.changeSeq;
    this.rows.clear();
    this.keys.length = 0;
    this.touched.clear();
    for (const id of this.pending.keys()) this.touched.add(id);
  }

  observe(change: OpenHistoryChange): void {
    if (!this.active()) return;
    const changedBoundary = !sameBoundary(this.source, change);
    if (!changedBoundary && change.changeSeq < this.source.changeSeq) return;
    const mustReset = changedBoundary || (change.reset && change.changeSeq > this.source.changeSeq);
    this.source = change;
    if (mustReset) {
      this.exact?.abort();
      this.exact = undefined;
      this.pending.clear();
      this.clearWalk();
      this.waitingForSource = false;
      this.restarts = 0;
      this.pageError = this.exactError = null;
    }
    for (const id of change.nonOpenIds) this.invalidate(id, true);
    for (const id of change.openIds) this.invalidate(id, false);
    if (mustReset || change.openIds.length !== 0 || change.nonOpenIds.length !== 0) this.publish();
    this.pump();
  }

  localChange(id: string): void {
    if (!this.active()) return;
    this.invalidate(id, true);
    this.publish();
    this.pump();
  }

  private invalidate(id: string, check: boolean): void {
    this.put(id, undefined);
    if (!this.exhausted) this.touched.add(id);
    if (check) this.pending.set(id, { floor: this.source.changeSeq }); else this.pending.delete(id);
  }

  retry(): void {
    if (!this.active() || this.waitingForSource) return;
    if (this.pageError !== null || this.exactError !== null) {
      this.pageError = this.exactError = null;
      this.restarts = 0;
      this.publish();
    }
    this.pump();
  }

  retire(): void {
    this.retired = true;
    this.page?.abort();
    this.exact?.abort();
  }

  private pump(): void {
    if (!this.active() || this.waitingForSource) return;
    if (this.page === undefined && !this.exhausted && this.pageError === null) void this.nextPage();
    if (this.exact === undefined && this.pending.size > 0 && this.exactError === null) void this.checkIds();
  }

  private async nextPage(): Promise<void> {
    const request = this.page = new AbortController();
    const current = () => this.active() && this.page === request;
    try {
      const answer = await this.read({ ...this.scope, cursor: this.cursor }, current, request.signal);
      if (!current() || answer === STALE_CONTROL_READ) return;
      if (!sameBoundary(this.source, answer)) { this.waitingForSource = true; return; }
      if (answer.resetRequired) {
        this.clearWalk();
        if (++this.restarts > maxRestarts) this.pageError = problem("group-history-restarted", i18n.t("panelErrors.taskHistoryRestartLimit"));
        this.publish();
        this.pump();
        return;
      }
      if (answer.changeSeq < this.startSeq) {
        this.pageError = problem("task-history-stale-page", i18n.t("panelErrors.taskHistoryStalePage"));
      } else {
        for (const rows of [answer.cards, answer.unreadable]) for (const row of rows) {
          if (!this.touched.has(row.groupId)) this.put(row.groupId, row);
        }
        this.cursor = answer.nextCursor;
        this.exhausted = this.cursor === null;
        if (this.exhausted) this.touched.clear();
      }
      this.publish();
    } catch (error) {
      if (current()) { this.pageError = controlFailureFrom(error); this.publish(); }
    } finally {
      if (current()) { this.page = undefined; this.pump(); }
    }
  }

  private async checkIds(): Promise<void> {
    const tickets = new Map<string, Ticket>();
    for (const entry of this.pending) {
      tickets.set(...entry);
      if (tickets.size === TASK_HISTORY_EXACT_LIMIT) break;
    }
    const request = this.exact = new AbortController();
    const current = () => this.active() && this.exact === request;
    try {
      const answer = await this.read({ ...this.scope, ids: [...tickets.keys()] }, current, request.signal);
      if (!current() || answer === STALE_CONTROL_READ) return;
      if (!sameBoundary(this.source, answer)) { this.waitingForSource = true; return; }
      const result = new Map<string, Row>();
      for (const rows of [answer.cards, answer.unreadable]) for (const row of rows) result.set(row.groupId, row);
      for (const [id, ticket] of tickets) {
        if (this.pending.get(id) !== ticket) continue;
        if (answer.changeSeq < ticket.floor) {
          this.exactError = problem("task-history-stale-id", i18n.t("panelErrors.taskHistoryStaleCheck"));
          continue;
        }
        this.pending.delete(id);
        this.put(id, result.get(id));
      }
      this.publish();
    } catch (error) {
      if (current()) { this.exactError = controlFailureFrom(error); this.publish(); }
    } finally {
      if (current()) { this.exact = undefined; this.pump(); }
    }
  }
}
