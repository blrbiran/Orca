/**
 * Checks spec 2026-10-22 §4.4, criterion 10 (plan Task 4, Review Focus 1): the integration-check setter is removed with
 * no alias (P1) -- no source, Web or skill file names it but the retired list -- while a ledger row written before the
 * removal stays readable: an old command id looked up again must answer its stored body, never
 * `control-command-result-invalid`, or history of a real panel database becomes unreadable on upgrade.
 */
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { RETIRED_GROUP_VERBS, RETIRED_VERBS } from "../../src/control/checks/retired.js";
import { canonicalBytes, sha256Canonical } from "../../src/control/canonicalJson.js";
import { lookupCommandResult } from "../../src/control/commandLedger.js";
import { openControlStore } from "../../src/control/store.js";
import { commandSuccessSchema, commandVerbSchema, rawAuthorityCommandSchema } from "../../src/control/webProtocol.js";
import type { ControlStore } from "../../src/control/store.js";

const VERB = "set-integration-check";

describe("the removed integration-check setter", () => {
  it("is named nowhere in src, web/src or skills but the retired list", async () => {
    const dir = await mkdtemp(join(tmpdir(), "removed-verb-"));
    try {
      const out = join(dir, "grep.txt");
      const grep = spawnSync("sh", ["-c", `grep -rn "${VERB}" src web/src skills > "${out}"; echo $? >> "${out}"`], { encoding: "utf8" });
      expect(grep.status).toBe(0);
      const lines = (await readFile(out, "utf8")).trim().split("\n");
      const code = lines.pop();
      // grep's own exit code: 0 = matches found (the retired list must be one), anything else is not a clean answer.
      expect(code).toBe("0");
      expect(lines.map((line) => line.split(":")[0]).sort()).toEqual(["src/control/checks/retired.ts"]);
      expect(RETIRED_VERBS).toEqual([VERB]);
    } finally { await rm(dir, { recursive: true, force: true }); }
  });

  it("is refused as a new command by the raw schema (no alias)", () => {
    expect(commandVerbSchema.safeParse(VERB).success).toBe(false);
    expect(rawAuthorityCommandSchema.safeParse({
      schema: "orca-raw-command-v1", commandId: "c-new", actorId: "owner", expectedRevision: 0, verb: VERB,
      target: { kind: "repository", repoId: "repo" }, payload: { enabled: true, command: null },
    }).success).toBe(false);
  });

  it("keeps a stored success row of it readable by its command id (GET groups/@repository:<r>/commands/<id>)", async () => {
    const root = await mkdtemp(join(tmpdir(), "removed-verb-db-"));
    const store = await openControlStore({ stateDir: join(root, "s") });
    try {
      const target = { kind: "repository", repoId: "repo" };
      const raw = { schema: "orca-raw-command-v1", commandId: "old-ic-1", actorId: "owner", expectedRevision: 0, verb: VERB, target, payload: { enabled: true, command: "npm test" } };
      const effective = { ...raw, schema: "orca-authority-command-v1" };
      const body = {
        schema: "orca-command-success-v1", commandId: "old-ic-1", actorId: "owner", verb: VERB, target, commandRevision: 1, projectionSeq: null,
        effectivePayloadHash: sha256Canonical(raw.payload), authorityCommandHash: sha256Canonical(effective),
        result: { kind: "integration-check-set", repoId: "repo", integrationCheck: { enabled: true, command: "npm test" } },
      };
      const json = canonicalBytes(body).toString("utf8");
      // The row as the ledger wrote it before the removal (commandLedger.ts persistCommandOutcome's columns).
      store.db.prepare(`INSERT INTO commands(group_id,id,payload_hash,result,ledger_version,scope_kind,scope_id,actor_id,verb,target_json,expected_revision,
        raw_request_json,raw_request_hash,effective_payload_json,effective_payload_hash,authority_command_json,authority_command_hash,
        original_status,body_json,response_bytes,command_revision,projection_seq,client,principal) VALUES (?,?,?,?,1,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
        "@repository:repo", "old-ic-1", sha256Canonical(raw), json, "repository", "repo", "owner", VERB, canonicalBytes(target).toString("utf8"), 0,
        canonicalBytes(raw).toString("utf8"), sha256Canonical(raw), canonicalBytes(raw.payload).toString("utf8"), sha256Canonical(raw.payload),
        canonicalBytes(effective).toString("utf8"), sha256Canonical(effective), 200, json, Buffer.from(json, "utf8"), 1, null, null, null,
      );
      // Ruling (2026-11-11, session f958ec3f): human approved rewriting necessary criteria; this now encodes the lookup also
      // answering the booked request's argumentsHash (issue #149; its value is pinned in commandLedger.test.ts).
      expect(lookupCommandResult(store, "@repository:repo", "old-ic-1")).toEqual({ schema: "orca-command-lookup-v1", originalStatus: 200, body, argumentsHash: expect.stringMatching(/^[0-9a-f]{64}$/) });
    } finally { store.close(); await rm(root, { recursive: true, force: true }); }
  });
});

/** A success row as the ledger wrote it (commandLedger.ts persistCommandOutcome's columns), for a retired verb's history. */
function insertStoredSuccess(store: ControlStore, scope: string, raw: { commandId: string; actorId: string; verb: string; target: object; payload: object }, body: object, status: number) {
  const effective = { ...raw, schema: "orca-authority-command-v1" };
  const json = canonicalBytes(body).toString("utf8");
  const target = raw.target as { kind: string; groupId?: string; repoId?: string };
  store.db.prepare(`INSERT INTO commands(group_id,id,payload_hash,result,ledger_version,scope_kind,scope_id,actor_id,verb,target_json,expected_revision,
    raw_request_json,raw_request_hash,effective_payload_json,effective_payload_hash,authority_command_json,authority_command_hash,
    original_status,body_json,response_bytes,command_revision,projection_seq,client,principal) VALUES (?,?,?,?,1,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
    scope, raw.commandId, sha256Canonical(raw), json, target.kind, target.groupId ?? target.repoId ?? scope, raw.actorId, raw.verb, canonicalBytes(raw.target).toString("utf8"), 0,
    canonicalBytes(raw).toString("utf8"), sha256Canonical(raw), canonicalBytes(raw.payload).toString("utf8"), sha256Canonical(raw.payload),
    canonicalBytes(effective).toString("utf8"), sha256Canonical(effective), status, json, Buffer.from(json, "utf8"), 1, 1, null, null,
  );
}

/**
 * Spec 2026-12-21-retire-estimate-history-forecast-design.md D1, §8: `orca group estimate` (verb `estimate`) is removed
 * with no alias, and the import results stop naming an estimate -- while a ledger row written before stays readable by
 * its command id, never `control-command-result-invalid`.
 */
describe("the removed estimate verb and the import result's estimate fields", () => {
  it("is refused as a new command by the raw schema (no alias)", () => {
    expect(RETIRED_GROUP_VERBS).toEqual(["estimate"]);
    expect(commandVerbSchema.safeParse("estimate").success).toBe(false);
    expect(rawAuthorityCommandSchema.safeParse({
      schema: "orca-raw-command-v1", commandId: "c-new", actorId: "owner", expectedRevision: 1, verb: "estimate",
      target: { kind: "group", groupId: "g" }, payload: { proposalVersion: 1, estimatorProfileId: "all", estimatorProfileHash: "b".repeat(64), estimateMode: "soft" },
    }).success).toBe(false);
  });

  // mutation: drop retiredGroupSuccessSchema from storedCommandSuccessSchema -> the lookup throws control-command-result-invalid, red
  it("keeps a stored estimate-created row readable by its command id", async () => {
    const root = await mkdtemp(join(tmpdir(), "removed-estimate-db-"));
    const store = await openControlStore({ stateDir: join(root, "s") });
    try {
      const target = { kind: "group", groupId: "g" };
      const raw = { schema: "orca-raw-command-v1", commandId: "old-estimate-1", actorId: "owner", expectedRevision: 1, verb: "estimate", target,
        payload: { proposalVersion: 1, estimatorProfileId: "all", estimatorProfileHash: "b".repeat(64), estimateMode: "soft" } };
      const body = {
        schema: "orca-command-success-v1", commandId: "old-estimate-1", actorId: "owner", verb: "estimate", target, commandRevision: 2, projectionSeq: 2,
        effectivePayloadHash: sha256Canonical(raw.payload), authorityCommandHash: sha256Canonical({ ...raw, schema: "orca-authority-command-v1" }),
        result: { kind: "estimate-created", estimateId: "estimate-1", estimateVersion: 1, estimateState: "queued", reasonCode: null, wakeId: "scheduler-wake:g:estimate:estimate-1" },
      };
      insertStoredSuccess(store, "g", raw, body, 202);
      expect(lookupCommandResult(store, "g", "old-estimate-1")).toEqual({ schema: "orca-command-lookup-v1", originalStatus: 202, body, argumentsHash: expect.stringMatching(/^[0-9a-f]{64}$/) });
    } finally { store.close(); await rm(root, { recursive: true, force: true }); }
  });

  // mutation: make the imported / draft-accepted results' estimate fields non-optional again -> a new result without them fails, red;
  // drop them from the schema -> an older stored result with them fails, red
  it("reads an import and a draft accept answered with or without the estimate fields", () => {
    const common = { schema: "orca-command-success-v1", actorId: "owner", target: { kind: "group", groupId: "g" }, commandRevision: 1, projectionSeq: 1,
      effectivePayloadHash: "a".repeat(64), authorityCommandHash: "b".repeat(64) };
    const imported = { ...common, commandId: "i", verb: "import-plan", result: { kind: "imported", groupId: "g" } };
    const accepted = { ...common, commandId: "r", verb: "requirement-draft-accept", result: { kind: "requirement-draft-accepted", draftNo: 1, documentSha256: "c".repeat(64), exportWakeId: "w" } };
    expect(commandSuccessSchema.safeParse(imported).success).toBe(true);
    expect(commandSuccessSchema.safeParse({ ...imported, result: { ...imported.result, estimateId: null, estimateState: "none", estimateReasonCode: null } }).success).toBe(true);
    expect(commandSuccessSchema.safeParse({ ...imported, result: { ...imported.result, estimateId: "estimate-1", estimateState: "queued", estimateReasonCode: null } }).success).toBe(true);
    expect(commandSuccessSchema.safeParse(accepted).success).toBe(true);
    expect(commandSuccessSchema.safeParse({ ...accepted, result: { ...accepted.result, estimateId: null, estimateState: "none" } }).success).toBe(true);
  });
});

/** Landed-undo spec 2026-12-23, Correction 1: `orca decision approve|reject` are removed; their stored answers stay readable. */
describe("the removed answers a person gave", () => {
  // mutation: drop retiredDecisionSuccessSchema from storedCommandSuccessSchema -> the lookup throws control-command-result-invalid, red
  it.each([
    ["approve-pending-decision", { pendingId: "pending-r-0", undoHow: "git revert HEAD" }, { kind: "pending-decision-approved", pendingId: "pending-r-0", decisionId: "r/agent-0" }],
    ["reject-pending-decision", { pendingId: "pending-r-0" }, { kind: "pending-decision-rejected", pendingId: "pending-r-0", correctionId: "c_0123456789abcdef" }],
    // Spec 2026-12-24-retire-preexisting-failure-question G3 (#802). mutation: drop its schema from storedCommandSuccessSchema -> red
    ["answer-preexisting-failure", { command: "npm test", answer: "relative" }, { kind: "preexisting-failure-answered", groupId: "g", command: "npm test", answer: "relative" }],
  ])("%s is refused as a new command and its stored answer is still read by command id", async (verb, payload, result) => {
    expect(commandVerbSchema.safeParse(verb).success).toBe(false);
    const root = await mkdtemp(join(tmpdir(), "removed-decision-db-"));
    const store = await openControlStore({ stateDir: join(root, "s") });
    try {
      const target = { kind: "group", groupId: "g" };
      const raw = { schema: "orca-raw-command-v1", commandId: "old-1", actorId: "owner", expectedRevision: 1, verb, target, payload };
      expect(rawAuthorityCommandSchema.safeParse(raw).success).toBe(false);
      const body = {
        schema: "orca-command-success-v1", commandId: "old-1", actorId: "owner", verb, target, commandRevision: 2, projectionSeq: 2,
        effectivePayloadHash: sha256Canonical(payload), authorityCommandHash: sha256Canonical({ ...raw, schema: "orca-authority-command-v1" }), result,
      };
      insertStoredSuccess(store, "g", raw, body, 200);
      expect(lookupCommandResult(store, "g", "old-1")).toMatchObject({ originalStatus: 200, body });
    } finally { store.close(); await rm(root, { recursive: true, force: true }); }
  });
});
