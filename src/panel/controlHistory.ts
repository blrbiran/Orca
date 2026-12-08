import { createHash } from "node:crypto";
import { z } from "zod";
import { terminalKindOf, type TerminalKind } from "../control/archivedMark.js";
import { ControlError } from "../control/errors.js";
import { readProjectionState } from "../control/projectionJournal.js";
import { hasRequirementBlock } from "../control/requirementRecords.js";
import { idSchema, safeInteger } from "../control/schema.js";
import type { ControlStore } from "../control/store.js";
import type { GroupSummaryV1 } from "../control/webProtocol.js";
import { flowRoleSql } from "../flow/groups.js";
import { readGroupSummary } from "./controlViews.js";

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

const encode = (cursor: Cursor): string => Buffer.from(JSON.stringify(cursor)).toString("base64url");
const keyDigest = (key: Uint8Array): string => createHash("sha256").update(key).digest("hex");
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
    const row = store.db.prepare("SELECT CAST(id AS BLOB) AS key FROM groups WHERE rowid=CAST(? AS INTEGER)").get(rowId);
    if (!(row?.key instanceof Uint8Array) || keyDigest(row.key) !== digest) return { ...view, resetRequired: true };
    anchor = row.key;
  }
  const statement = store.db.prepare(`SELECT g.body, CAST(g.id AS BLOB) AS key, CAST(g.rowid AS TEXT) AS row_id, ${flowRoleSql("g")} IS NOT NULL AS is_flow
    FROM (SELECT id, body, rowid FROM groups${anchor === undefined ? "" : " WHERE id COLLATE BINARY > CAST(? AS TEXT)"}
          ORDER BY id COLLATE BINARY LIMIT ${scanBudget + 1}) g ORDER BY g.id COLLATE BINARY`);
  const rows = anchor === undefined ? statement.all() : statement.all(anchor);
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
