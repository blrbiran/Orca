/**
 * Panel id resolution spec 2026-12-19 (#732): the one place a typed group or task id -- the full id or a unique prefix --
 * becomes a stored id. Index lookups only (`groups.id`, `work_items(group_id,id)` are primary keys): an exact match, else
 * a range scan of at most AMBIGUITY_SHOWN + 1 rows. An exact id wins over a longer id it prefixes; two prefix matches are
 * never guessed between.
 */
import type { DatabaseSync } from "node:sqlite";

/** How many candidates an ambiguous answer names; one more row is read to know there are more. */
const AMBIGUITY_SHOWN = 20;
/** idSchema's alphabet: text with any other character cannot begin a stored id. */
const PREFIX = /^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/;

export type IdResolution =
  | { ok: true; groupId: string; taskId?: string }
  | { ok: false; status: 404 | 409; code: "group-not-found" | "task-not-found" | "id-ambiguous"; message: string };

type Match = { id: string } | { candidates: string[] } | null;

function match(db: DatabaseSync, table: "groups" | "work_items", given: string, groupId?: string): Match {
  if (given.length > 200 || !PREFIX.test(given)) return null;
  const scope = table === "groups" ? "" : "group_id=? AND json_extract(body,'$.kind')='task' AND ";
  const bound = groupId === undefined ? [] : [groupId];
  const exact = db.prepare(`SELECT id FROM ${table} WHERE ${scope}id=?`).get(...bound, given);
  if (exact !== undefined) return { id: String(exact.id) };
  const rows = db.prepare(`SELECT id FROM ${table} WHERE ${scope}id>=? AND id<?||char(1114111) ORDER BY id LIMIT ${AMBIGUITY_SHOWN + 1}`)
    .all(...bound, given, given).map((row) => String(row.id)).filter((id) => id.startsWith(given));
  if (rows.length === 0) return null;
  return rows.length === 1 ? { id: rows[0]! } : { candidates: rows };
}

const ambiguous = (kind: string, given: string, candidates: string[]): IdResolution => ({
  ok: false, status: 409, code: "id-ambiguous",
  message: `${kind} ${JSON.stringify(given)} matches ${candidates.length > AMBIGUITY_SHOWN ? `more than ${AMBIGUITY_SHOWN}` : candidates.length}: ${candidates.slice(0, AMBIGUITY_SHOWN).join(", ")}`,
});

/** The group a typed id names and, given a task too, the task of that group it names. */
export function resolveControlIds(db: DatabaseSync, given: { group: string; task?: string }): IdResolution {
  const group = match(db, "groups", given.group);
  if (group === null) return { ok: false, status: 404, code: "group-not-found", message: `no group ${JSON.stringify(given.group)}` };
  if ("candidates" in group) return ambiguous("group", given.group, group.candidates);
  if (given.task === undefined) return { ok: true, groupId: group.id };
  const task = match(db, "work_items", given.task, group.id);
  if (task === null) return { ok: false, status: 404, code: "task-not-found", message: `no task ${JSON.stringify(given.task)} in group ${group.id}` };
  if ("candidates" in task) return ambiguous(`task of group ${group.id}`, given.task, task.candidates);
  return { ok: true, groupId: group.id, taskId: task.id };
}
