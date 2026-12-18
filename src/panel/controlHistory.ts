import { createHash } from "node:crypto";
import { z } from "zod";
import { terminalKindOf, type TerminalKind } from "../control/archivedMark.js";
import { ControlError } from "../control/errors.js";
import { observeForeignCommits } from "../control/openCursor.js";
import { readProjectionState } from "../control/projectionJournal.js";
import { hasRequirementBlock } from "../control/requirementRecords.js";
import { idSchema, safeInteger } from "../control/schema.js";
import type { ControlStore } from "../control/store.js";
import type { GroupSummaryV1 } from "../control/webProtocol.js";
import { flowRoleSql } from "../flow/groups.js";
import { readGroupSummary, readTaskHistoryCard, taskHistoryOwner, TaskHistoryOwnerError } from "./controlViews.js";
import { TASK_HISTORY_EXACT_LIMIT as exactIdCap, taskHistoryKindSchema as taskKindSchema, type TaskHistoryScope, type TaskHistoryV1 } from "../contracts/taskHistoryProtocol.js";

const scanBudget = 128;
const kindSchema = z.enum(["archived", "closed", "terminal"]);
const surfaceSchema = z.enum(["tasks", "requirements"]);
// Rowid locates the key; the digest detects absence or reuse without serializing a corrupt key into a URL.
const rowIdSchema = z.string().regex(/^(?:0|-?[1-9][0-9]{0,18})$/).refine(value => BigInt.asIntN(64, BigInt(value)) === BigInt(value));
const digestSchema = z.string().regex(/^[0-9a-f]{64}$/);
/** v1 (legacy bytes, legacy meaning): bound to the change sequence, so any write anywhere resets the walk. */
const cursorV1Schema = z.tuple([z.literal(1), z.string().min(1).max(200), safeInteger, kindSchema, surfaceSchema, idSchema.nullable(), rowIdSchema, digestSchema]);
/**
 * #644 §9.6 (#646d): v2 is a keyset bound to the epoch only. A walk continues strictly after the last key it examined,
 * whatever else is written meanwhile, so it completes under a write storm; each group is returned at most once, and a
 * group that turns terminal (or stops being terminal) mid-walk is seen or not according to where the walk is. Only the
 * anchor row itself going away (or being replaced) resets, as in v1.
 */
const cursorV2Schema = z.tuple([z.literal(2), z.string().min(1).max(200), kindSchema, surfaceSchema, idSchema.nullable(), rowIdSchema, digestSchema]);
const cursorSchema = z.union([cursorV1Schema, cursorV2Schema]);
const querySchema = z.object({
  kind: kindSchema, surface: surfaceSchema, repoId: idSchema.optional(),
  limit: z.string().regex(/^(?:[1-9][0-9]?|100)$/).optional(),
  cursor: z.string().min(1).max(6144).regex(/^[A-Za-z0-9_-]+$/).optional(),
}).strict();
type Cursor = z.infer<typeof cursorSchema>;
interface HistoryQuery {
  kind: z.infer<typeof kindSchema>;
  surface: z.infer<typeof surfaceSchema>;
  repoId: string | null;
  limit: number;
  cursor: Cursor | null;
}
interface GroupHistoryV1 {
  schema: "orca-control-group-history-v1";
  epoch: string;
  changeSeq: number;
  resetRequired: boolean;
  groups: GroupSummaryV1[];
  unreadable: { groupId: string; reason: string; requirement: boolean | null }[];
  nextCursor: string | null;
}

const encode = (cursor: Cursor | TaskHistoryCursor): string => Buffer.from(JSON.stringify(cursor)).toString("base64url");
const keyDigest = (key: Uint8Array): string => createHash("sha256").update(key).digest("hex");

function historyAnchor(store: ControlStore, rowId: string, digest: string): Uint8Array | undefined {
  const row = store.db.prepare("SELECT CAST(id AS BLOB) AS key FROM groups WHERE rowid=CAST(? AS INTEGER)").get(rowId);
  return row?.key instanceof Uint8Array && keyDigest(row.key) === digest ? row.key : undefined;
}

const candidateColumns = `g.body, CAST(g.id AS BLOB) AS key, CAST(g.rowid AS TEXT) AS row_id, ${flowRoleSql("g")} IS NOT NULL AS is_flow`;
function historyRange(store: ControlStore, anchor: Uint8Array | undefined) {
  const statement = store.db.prepare(`SELECT ${candidateColumns}
    FROM (SELECT id, body, rowid FROM groups${anchor === undefined ? "" : " WHERE id COLLATE BINARY > CAST(? AS TEXT)"}
          ORDER BY id COLLATE BINARY LIMIT ${scanBudget + 1}) g ORDER BY g.id COLLATE BINARY`);
  return anchor === undefined ? statement.all() : statement.all(anchor);
}

const badQuery = (): never => { throw new ControlError("query-invalid", "invalid group history query or cursor"); };

export function parseHistoryQuery(raw: Record<string, unknown>): HistoryQuery {
  const parsed = querySchema.safeParse(raw);
  if (!parsed.success) return badQuery();
  const { kind, surface, repoId = null, limit = "40", cursor } = parsed.data;
  let anchor: Cursor | null = null;
  if (cursor !== undefined) {
    try {
      anchor = cursorSchema.parse(JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")));
    } catch { return badQuery(); }
    const scope = anchor[0] === 1 ? anchor.slice(3, 6) : anchor.slice(2, 5);
    if (encode(anchor) !== cursor || scope[0] !== kind || scope[1] !== surface || scope[2] !== repoId) return badQuery();
  }
  return { kind, surface, repoId, limit: Number(limit), cursor: anchor };
}

/** The project a terminal group's body names, or null when that cannot be established (taskHistoryOwner refuses it). */
function ownerOf(groupId: string, body: unknown): string | null {
  if (body === null || typeof body !== "object") return null;
  try { return taskHistoryOwner(groupId, body as Record<string, unknown>).repoId; }
  catch (error) { if (error instanceof TaskHistoryOwnerError) return null; throw error; }
}

/** Runs under the route's read-only snapshot. The primary-key bound precedes the flow and terminal filters. */
export function readGroupHistory(store: ControlStore, epoch: string, query: HistoryQuery): GroupHistoryV1 {
  const { changeSeq } = readProjectionState(store);
  const view: GroupHistoryV1 = {
    schema: "orca-control-group-history-v1", epoch, changeSeq, resetRequired: false,
    groups: [], unreadable: [], nextCursor: null,
  };
  if (query.cursor !== null && (query.cursor[1] !== epoch || (query.cursor[0] === 1 && query.cursor[2] !== changeSeq))) {
    return { ...view, resetRequired: true };
  }

  let anchor: Uint8Array | undefined;
  if (query.cursor !== null) {
    const [rowId, digest] = query.cursor[0] === 1 ? [query.cursor[6], query.cursor[7]] : [query.cursor[5], query.cursor[6]];
    anchor = historyAnchor(store, rowId, digest);
    if (anchor === undefined) return { ...view, resetRequired: true };
  }
  const rows = historyRange(store, anchor);
  let examined = 0;
  for (const row of rows) {
    if (examined === scanBudget || view.groups.length + view.unreadable.length === query.limit) break;
    examined++;
    if (row.is_flow !== 0 || !(row.key instanceof Uint8Array)) continue;
    const id = idSchema.safeParse(Buffer.from(row.key).toString("utf8"));
    if (!id.success) continue;
    const groupId = id.data;
    let body: unknown, kind: TerminalKind | null;
    try {
      body = JSON.parse(String(row.body));
      kind = terminalKindOf(body);
    } catch (error) {
      if (error instanceof SyntaxError || error instanceof ControlError && error.code === "recovery-blocked") continue;
      throw error;
    }
    if (kind === null || (query.kind !== "terminal" && kind !== query.kind)) continue;
    const requirement = body === null || typeof body !== "object" ? null : hasRequirementBlock(body as { requirement?: unknown });
    if (query.surface === "requirements" && requirement === false) continue;
    // #716: another project's group is skipped before it is derived, by the owner Tasks' history attributes it to
    // (taskHistoryOwner, so both history routes place a group, and its diagnostic, in the same project). A group whose
    // owner its body cannot establish is derived and judged by its summary below; its diagnostic shows in every project.
    if (query.repoId !== null) {
      const owner = ownerOf(groupId, body);
      if (owner !== null && owner !== query.repoId) continue;
    }
    try {
      const group = readGroupSummary(store, groupId);
      if (query.repoId !== null && group.repoId !== query.repoId) continue;
      if (query.surface === "requirements" && group.requirement === undefined) continue;
      // As V1 decorates a terminal card (controlOverview: a terminal group needs no one), so a consumer that falls back
      // to its own needs-attention rule never flags an archived card (#644 §9.6 review M3).
      view.groups.push({ ...group, needsYou: false });
    } catch (error) {
      if (!(error instanceof ControlError) || error.code !== "recovery-blocked") throw error;
      view.unreadable.push({ groupId, reason: error.detail ?? error.code, requirement });
    }
  }
  if (examined < rows.length) {
    const { row_id, key } = rows[examined - 1]!;
    if (typeof row_id !== "string" || !(key instanceof Uint8Array)) throw new ControlError("recovery-blocked", "group-history-cursor-unrepresentable");
    view.nextCursor = encode([2, epoch, query.kind, query.surface, query.repoId, row_id, keyDigest(key)]);
  }
  return view;
}

const taskCursorSchema = z.tuple([z.literal("task-history-v1"), z.string().min(1).max(200), safeInteger, taskKindSchema, idSchema.nullable(), rowIdSchema, digestSchema]);
type TaskHistoryCursor = z.infer<typeof taskCursorSchema>;
const taskQuerySchema = querySchema.omit({ surface: true }).extend({
  kind: taskKindSchema,
  ids: z.string().min(1).max(exactIdCap * 201 - 1).optional(),
});
type TaskHistoryQuery = TaskHistoryScope & ({ ids: string[] } | { limit: number; cursor: TaskHistoryCursor | null });

export function parseTaskHistoryQuery(raw: Record<string, unknown>): TaskHistoryQuery {
  const bad = (): never => { throw new ControlError("query-invalid", "invalid task history query or cursor"); };
  const parsed = taskQuerySchema.safeParse(raw);
  if (!parsed.success) return bad();
  const { kind, repoId = null, limit, cursor, ids } = parsed.data;
  if (ids !== undefined) {
    if (limit !== undefined || cursor !== undefined) return bad();
    const keys = ids.split(",");
    if (keys.length > exactIdCap || new Set(keys).size !== keys.length || keys.some(key => !idSchema.safeParse(key).success)) return bad();
    return { kind, repoId, ids: keys };
  }
  let anchor: TaskHistoryCursor | null = null;
  if (cursor !== undefined) {
    try { anchor = taskCursorSchema.parse(JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"))); }
    catch { return bad(); }
    if (encode(anchor) !== cursor || anchor[3] !== kind || anchor[4] !== repoId) return bad();
  }
  return { kind, repoId, limit: Number(limit ?? "40"), cursor: anchor };
}

function appendTaskHistoryCandidate(store: ControlStore, view: TaskHistoryV1, row: Record<string, unknown>): void {
  if (row.is_flow !== 0 || !(row.key instanceof Uint8Array)) return;
  const id = idSchema.safeParse(Buffer.from(row.key).toString("utf8"));
  if (!id.success) return;
  const groupId = id.data, rawBody = String(row.body);
  let body: Record<string, unknown>;
  try {
    body = JSON.parse(rawBody);
    if (terminalKindOf(body) !== view.kind) return;
  } catch (error) {
    // Open diagnostics own malformed bodies and marks, not either terminal category.
    if (error instanceof SyntaxError || error instanceof ControlError && error.code === "recovery-blocked") return;
    throw error;
  }

  let repoId: string | null = null;
  try {
    const owner = taskHistoryOwner(groupId, body);
    repoId = owner.repoId;
    if (view.repoId !== null && repoId !== view.repoId) return;
    view.cards.push(readTaskHistoryCard(store, groupId, view.kind, rawBody, body, owner));
  } catch (error) {
    if (!(error instanceof ControlError) || error.code !== "recovery-blocked") throw error;
    if (error instanceof TaskHistoryOwnerError) repoId = null;
    if (view.repoId === null || view.repoId === repoId) {
      view.unreadable.push({ groupId, kind: view.kind, repoId, reason: error.detail ?? error.code, requirement: hasRequirementBlock(body) });
    }
  }
}

/** One generation observation and one shared candidate classifier under the caller's read-only snapshot. */
export function readTaskHistory(store: ControlStore, epoch: string, query: TaskHistoryQuery): TaskHistoryV1 {
  const { changeSeq } = readProjectionState(store); // Establish the snapshot before observing PRAGMA data_version.
  const generation = observeForeignCommits(store);
  const view: TaskHistoryV1 = {
    schema: "orca-control-task-history-v1", epoch, generation, changeSeq, kind: query.kind, repoId: query.repoId,
    resetRequired: false, cards: [], unreadable: [], nextCursor: null,
  };
  if ("ids" in query) {
    const rows = store.db.prepare(`SELECT ${candidateColumns} FROM json_each(?) ids CROSS JOIN groups g ON g.id=ids.value ORDER BY g.id COLLATE BINARY`)
      .all(JSON.stringify(query.ids));
    for (const row of rows) appendTaskHistoryCandidate(store, view, row);
    return view;
  }
  let anchor: Uint8Array | undefined;
  if (query.cursor !== null) {
    const [, cursorEpoch, cursorGeneration, , , rowId, digest] = query.cursor;
    if (cursorEpoch !== epoch || cursorGeneration !== generation) return { ...view, resetRequired: true };
    anchor = historyAnchor(store, rowId, digest);
    if (anchor === undefined) return { ...view, resetRequired: true };
  }
  const rows = historyRange(store, anchor);
  let examined = 0;
  for (const row of rows) {
    if (examined === scanBudget || view.cards.length + view.unreadable.length === query.limit) break;
    examined++;
    appendTaskHistoryCandidate(store, view, row);
  }
  if (examined < rows.length) {
    const { row_id, key } = rows[examined - 1]!;
    if (typeof row_id !== "string" || !(key instanceof Uint8Array)) throw new ControlError("recovery-blocked", "task-history-cursor-unrepresentable");
    view.nextCursor = encode(["task-history-v1", epoch, generation, query.kind, query.repoId, row_id, keyDigest(key)]);
  }
  return view;
}
