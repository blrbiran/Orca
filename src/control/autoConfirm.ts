import { archivedMarkOf } from "./archivedMark.js";
import { canonicalBytes } from "./canonicalJson.js";
import { groupRepoId } from "./dirGroup.js";
import { unsetNamedSuite } from "./fullSuite.js";
import { integrationChosen, readGroupIntegration, readIntegrationDefault } from "./integrationScheme.js";
import type { ImportDefaults } from "./planImport.js";
import { readBudgetProposal } from "./queries.js";
import { readStopIntent } from "./stopIntent.js";
import type { ControlStore } from "./store.js";
import { readSystemDebugMark } from "./systemDebugMark.js";
import { AWAITING_CONFIRM_CODES } from "./webProtocol.js";

/**
 * Tester round 2 spec §7.2 (ruling H4): an unlimited-token group a person created is confirmed by Orca (`orca-auto`) once
 * nothing blocks it. This module is the pass's only predicate (review I3 / round 2 N5): every port-free condition, in the
 * spec's order, as code (Rule 5). Condition 10 (the agent slots resolve as `orca-auto`) needs the port; its failure is
 * booked under condition 9's command id, so a reader sees it here as condition 9 with `booked`.
 */
export type AutoConfirmBlockerCode =
  | "not-draft" | "limited" | "archived" | "stopped" | "stop-intent" | "flow-child" | "system-debug" | "correction-debug"
  | "proposal-not-editable" | "delivery-scheme" | "estimate-running" | "defaults-missing" | "already-attempted"
  | "not-person-created" | "full-suite-unset";
export type AutoConfirmBlocker = {
  condition: 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 11 | 12;
  code: AutoConfirmBlockerCode;
  /** Condition 9 only: the error code of the booked row (e.g. "auto-confirm-selections-unresolved"); absent if it succeeded. */
  booked?: string;
};

/** One attempt per proposal version (condition 9): a person's edit bumps the version and allows a new one. */
export const autoConfirmCommandId = (proposalVersion: number): string => `orca-auto-confirm-unlimited-v${proposalVersion}`;

type Body = Record<string, unknown>;
type Check = (store: ControlStore, group: Body, defaults: ImportDefaults | null) => AutoConfirmBlocker | null;
const groupIdOf = (group: Body): string => String(group.groupId);

/** The `error.code` of a booked command row's result, or null for a success or an unreadable row. */
export function bookedErrorCode(store: ControlStore, groupId: string, commandId: string): { booked: boolean; code: string | null } {
  const row = store.db.prepare("SELECT result FROM commands WHERE group_id=? AND id=?").get(groupId, commandId);
  if (row === undefined) return { booked: false, code: null };
  try {
    const code = (JSON.parse(String(row.result)) as { error?: { code?: unknown } }).error?.code;
    return { booked: true, code: typeof code === "string" ? code : null };
  } catch { return { booked: true, code: null }; }
}

/**
 * Condition 11 (review C2, round 2 minor): a person created the group -- the `createdByPerson` stamp written at import
 * and accept -- or the person's schedule fired it (`origin.kind = "schedule"`). A group from before the stamp falls back
 * to the principal of its first successful `import-plan` / `requirement-draft-accept` command.
 */
export function personCreated(store: ControlStore, group: Body): boolean {
  if (group.createdByPerson === true) return true;
  if ((group.origin as { kind?: unknown } | undefined)?.kind === "schedule") return true;
  if (group.createdByPerson === false) return false;
  const row = store.db.prepare("SELECT principal FROM commands WHERE group_id=? AND verb IN ('import-plan','requirement-draft-accept') AND original_status < 400 ORDER BY rowid LIMIT 1").get(groupIdOf(group));
  const principal = row === undefined || row.principal === null ? null : String(row.principal);
  return principal === "web" || (principal !== null && principal.startsWith("user:"));
}

/**
 * Working-tree delivery spec §4.2 (controller ruling C1, amending tester round 2 §7.2 condition 6 / H4): a group whose
 * record is `working-tree` and canonical-byte-equal to the repository's stored default (only a person can store one)
 * passes condition 6; the answer is the record's scheme hash, which the automatic confirmer sends as `integrationHash`.
 * Any other non-keep record (a publishing delivery an owner approves per group) answers null.
 */
export function workingTreeDefaultCopy(store: ControlStore, group: Body): string | null {
  const record = readGroupIntegration(group);
  if (record === null || record.scheme.delivery !== "working-tree") return null;
  let repoId: string;
  try { repoId = groupRepoId(store, groupIdOf(group), group); } catch { return null; }
  return integrationChosen(store, repoId) && canonicalBytes(readIntegrationDefault(store, repoId).scheme).equals(canonicalBytes(record.scheme)) ? record.schemeHash : null;
}

/**
 * #388: the operator whose preferences the automatic confirm resolves against. The pass used to resolve as `orca-auto`,
 * which holds no `agent_preferences` row, so every `perAgent` model choice fell back to the descriptor default (lock
 * group: `gpt-6-sol`, a model the provider refuses). A person-created group takes its creator's principal; the panel's
 * own recordings take the panel operator (its preferences are the ones `set-agent-preferences` writes there). Null when
 * neither can be named, and the caller keeps resolving as `orca-auto`, as before.
 */
export function selectionOperatorOf(store: ControlStore, group: Body): string | null {
  const row = store.db.prepare("SELECT principal FROM commands WHERE group_id=? AND verb IN ('import-plan','requirement-draft-accept') AND original_status < 400 ORDER BY rowid LIMIT 1").get(groupIdOf(group));
  const principal = row === undefined || row.principal === null ? null : String(row.principal);
  if (principal !== null && principal.startsWith("user:")) return principal;
  const panel = store.db.prepare("SELECT value FROM meta WHERE key='panelOperatorId'").get();
  return panel === undefined ? null : String(panel.value);
}

const CHECKS: ReadonlyArray<readonly [AutoConfirmBlocker["condition"], Check]> = [
  [1, (_store, group) => group.status === "draft" && Object.hasOwn(group, "planHash") ? null : { condition: 1, code: "not-draft" }],
  [2, (_store, group) => (group.limit as { tokens?: unknown } | undefined)?.tokens === null ? null : { condition: 2, code: "limited" }],
  [3, (store, group) => archivedMarkOf(group) !== null ? { condition: 3, code: "archived" }
    : group.stopped === true ? { condition: 3, code: "stopped" }
      : readStopIntent(store, groupIdOf(group)) !== null ? { condition: 3, code: "stop-intent" } : null],
  [4, (_store, group) => Object.hasOwn(group, "flow") ? { condition: 4, code: "flow-child" }
    : readSystemDebugMark(group) !== null ? { condition: 4, code: "system-debug" }
      : typeof group.debug === "object" && group.debug !== null ? { condition: 4, code: "correction-debug" } : null],
  [5, (store, group) => readBudgetProposal(store, groupIdOf(group)).state === "editable" ? null : { condition: 5, code: "proposal-not-editable" }],
  [6, (store, group) => workingTreeDefaultCopy(store, group) !== null || readGroupIntegration(group) === null ? null : { condition: 6, code: "delivery-scheme" }],
  [7, (store, group) => store.db.prepare("SELECT 1 FROM estimates WHERE group_id=? AND state IN ('running','start-unknown') LIMIT 1").get(groupIdOf(group)) === undefined
    ? null : { condition: 7, code: "estimate-running" }],
  [8, (_store, _group, defaults) => defaults !== null && defaults.estimatorProfileId !== null && defaults.estimatorProfileHash !== null
    ? null : { condition: 8, code: "defaults-missing" }],
  [9, (store, group) => {
    const attempt = bookedErrorCode(store, groupIdOf(group), autoConfirmCommandId(readBudgetProposal(store, groupIdOf(group)).proposalVersion));
    return !attempt.booked ? null : { condition: 9, code: "already-attempted", ...(attempt.code === null ? {} : { booked: attempt.code }) };
  }],
  [11, (store, group) => personCreated(store, group) ? null : { condition: 11, code: "not-person-created" }],
  // Tester #551: a requirement naming a full suite no task runs, in a project with no full-suite command, that no person
  // accepted without it -- only a person decides (set the command, or confirm withoutFullSuite); Orca does not run it.
  [12, (store, group) => unsetNamedSuite(store, group) === null ? null : { condition: 12, code: "full-suite-unset" }],
];

/**
 * Spec §7.2 (signature fixed in round 2 N5; D14 adds `defaults`, which live in the control config, not the store): the
 * first failing port-free condition (1-9, 11) for a parsed group body, or null when only condition 10 is left. Reads the
 * store only -- no I/O, no clock, no port. A body that cannot be read throws, as the store's own readers do.
 */
export function autoConfirmBlocker(store: ControlStore, group: Body, defaults: ImportDefaults | null): AutoConfirmBlocker | null {
  for (const [, check] of CHECKS) {
    const blocker = check(store, group, defaults);
    if (blocker !== null) return blocker;
  }
  return null;
}

/**
 * Spec §7.3: the group view's `autoConfirm`. `eligible`: conditions 2, 3, 4, 6 and 11 hold (the ones that do not change
 * while the person looks at the page, plus archive/stop), from the same checks; `refusedCode`: the error code booked
 * under the current proposal version's command id, or null.
 */
export function autoConfirmView(store: ControlStore, group: Body, proposalVersion: number): { eligible: boolean; refusedCode: string | null } {
  const eligible = CHECKS.filter(([condition]) => [2, 3, 4, 6, 11].includes(condition)).every(([, check]) => check(store, group, null) === null);
  return { eligible, refusedCode: bookedErrorCode(store, groupIdOf(group), autoConfirmCommandId(proposalVersion)).code };
}

/**
 * Tester #552 (human ruling 2026-12-02: count it, no change to the automatic confirm): a draft that waits for
 * `orca group confirm` needs a person only when the automatic confirm is blocked for a reason a person must act on.
 * Each blocker code, decided by what moves the group next:
 *  - counted -- only a person moves it: `limited` (auto-confirm is for unlimited groups), `delivery-scheme` (an owner
 *    approves a publishing delivery per group), `defaults-missing` (no estimator defaults until a person sets them),
 *    `proposal-not-editable` (the pass never confirms such a proposal), `already-attempted` (Orca's one attempt for this
 *    proposal version was booked, refused; it does not try again), `correction-debug` (a person checks the debug plan's
 *    write set before confirming it, debugPlan.ts), `full-suite-unset` (#551: the requirement names a full suite no
 *    task runs and the project sets none; a person sets it or confirms withoutFullSuite);
 *  - not counted -- something else moves it, or another line already says so: `estimate-running` (resolves itself),
 *    `not-draft` (not waiting for a confirm), `archived` (not live work), `stopped` / `stop-intent` (the status line counts
 *    stopped groups already; a resume, not a confirm, is their next step), `flow-child` (its flow confirms it),
 *    `system-debug` (Orca's own system-debug pass confirms it), `not-person-created` (the agent that created it holds the
 *    confirm; counting it would flash every agent's import-then-confirm).
 */
export const PERSON_CONFIRM_CODES = AWAITING_CONFIRM_CODES;
export type PersonConfirmCode = typeof PERSON_CONFIRM_CODES[number];

/** The person-actionable blocker of a draft waiting for its confirm, or null (not a draft, or Orca will move it). */
export function awaitingPersonConfirm(store: ControlStore, group: Body, defaults: ImportDefaults | null): PersonConfirmCode | null {
  if (group.status !== "draft") return null;
  const blocker = autoConfirmBlocker(store, group, defaults);
  return blocker !== null && (PERSON_CONFIRM_CODES as readonly string[]).includes(blocker.code) ? blocker.code as PersonConfirmCode : null;
}

/**
 * The summaries with `awaitingConfirm` set on each draft whose automatic confirm a person must take over. A group whose
 * stored facts do not read gets no field (the overview lists it as an issue already).
 */
export function withAwaitingConfirm<T extends { groupId: string; state?: string }>(store: ControlStore, defaults: ImportDefaults | null, groups: T[], observed?: ReadonlyMap<string, PersonConfirmCode | null>): Array<T & { awaitingConfirm?: PersonConfirmCode }> {
  return groups.map((group) => {
    if (group.state !== "draft") return group;
    const prior = observed?.get(group.groupId);
    if (prior !== undefined) return prior === null ? group : { ...group, awaitingConfirm: prior };
    try {
      const row = store.db.prepare("SELECT body FROM groups WHERE id=?").get(group.groupId);
      const code = row === undefined ? null : awaitingPersonConfirm(store, JSON.parse(String(row.body)) as Body, defaults);
      return code === null ? group : { ...group, awaitingConfirm: code };
    } catch { return group; }
  });
}
