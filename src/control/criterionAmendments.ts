import { z } from "zod";
import { ControlError } from "./errors.js";
import { criterionAmendmentSchema, type CriterionAmendment } from "./requirementRecords.js";
import type { ControlStore } from "./store.js";

/**
 * #542 (spec 2026-12-02 edit-accepted-criterion-lite §2.3-§2.4): the acceptance criteria as they stand after a person's
 * amendments. The accepted round's criteria are never rewritten; the amendments, applied in `n` order, give the current
 * text. `amended` names the accepted text, the latest amendment's number, who wrote it and why.
 */
export interface CurrentCriterion { id: string; text: string; amended?: { from: string; n: number; by: string; note: string } }

const invalid = (detail: string | number): never => { throw new ControlError("recovery-blocked", `requirement-criterion-amendments-invalid:${detail}`); };

/** The stored amendments of a raw group body's requirement block (none when absent); a broken shape fails closed. */
export function amendmentsOf(body: unknown): CriterionAmendment[] {
  const raw = (body as { requirement?: { criterionAmendments?: unknown } } | null)?.requirement?.criterionAmendments;
  if (raw === undefined) return [];
  const parsed = z.array(criterionAmendmentSchema).safeParse(raw);
  return parsed.success ? parsed.data : invalid("shape");
}

/**
 * Applies `amendments` to the accepted criteria. Spec Revision 1 R1.7: the chain is checked on every read -- entry k has
 * `n` k, names a criterion that exists, and its `from` is the text entries 1..k-1 left -- and any break fails closed.
 */
export function currentCriteria(accepted: ReadonlyArray<{ id: string; text: string }>, amendments: readonly CriterionAmendment[]): CurrentCriterion[] {
  const current = new Map<string, CurrentCriterion>(accepted.map((c) => [c.id, { id: c.id, text: c.text }]));
  amendments.forEach((entry, index) => {
    const criterion = current.get(entry.ac);
    if (entry.n !== index + 1 || criterion === undefined || criterion.text !== entry.from) invalid(index + 1);
    current.set(entry.ac, { id: entry.ac, text: entry.text,
      amended: { from: criterion!.amended?.from ?? criterion!.text, n: entry.n, by: entry.by, note: entry.note } });
  });
  return accepted.map((c) => current.get(c.id)!);
}

/**
 * #542 (spec §2.7, Revision 1 R1.2): a copy of a group's plan (a library save, or a schedule made from the group) would
 * carry the accepted criterion text in its success conditions, silently undoing a person's amendment for every reuse --
 * refused while the group has any amendment.
 */
export function refuseAmendedSource(store: ControlStore, groupId: string): void {
  const row = store.db.prepare("SELECT body FROM groups WHERE id=?").get(groupId);
  if (row !== undefined && amendmentsOf(JSON.parse(String(row.body))).length > 0) throw new ControlError("requirement-criterion-amended", groupId);
}
