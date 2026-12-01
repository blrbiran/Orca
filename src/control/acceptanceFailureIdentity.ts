import { createHash } from "node:crypto";
import type { ControlStore } from "./store.js";

export type { AcceptanceFailureIdentity, FailureIdentityParse, FailureIdentityParseStatus } from "ccloop/test-outcomes";
export { failureIdentitiesOf } from "ccloop/test-outcomes";
import type { AcceptanceFailureIdentity, FailureIdentityParseStatus } from "ccloop/test-outcomes";

export interface AcceptanceFailureAttempt {
  exit: string;
  failureIdentityStatus?: FailureIdentityParseStatus;
  failureIdentities?: AcceptanceFailureIdentity[];
  reportedFailures?: number | null;
  blockCount?: number;
  tests?: number | null;
  tail?: string;
}

const sha256 = (value: string): string => createHash("sha256").update(value).digest("hex");

export function acceptanceSetupDigest(setup: readonly string[]): string {
  return sha256(JSON.stringify([...setup]));
}

export interface AcceptanceFailureBaselineKey {
  repoId: string;
  base: string;
  command: string;
  setupDigest: string;
  reporter: "node-test-tap-v1";
}

export interface RecordAcceptanceFailureIdentitiesInput extends AcceptanceFailureBaselineKey {
  identities: readonly AcceptanceFailureIdentity[];
  source: "task-base-check" | "group-acceptance";
  groupId: string;
  runId: string;
  at: number;
  /** The base run's own `# tests N` and exit, kept so a cached baseline still feeds #387's shortfall rule. */
  tests?: number | null;
  exit?: string;
}

/** Add complete red observations without allowing a later green run to erase known base failures. */
export function recordAcceptanceFailureIdentities(store: ControlStore, input: RecordAcceptanceFailureIdentitiesInput): void {
  const insert = store.db.prepare(`INSERT INTO acceptance_failure_baselines
    (repo_id,base,command,setup_digest,reporter,identity,file,test_path_json,diagnostic_hash,source,group_id,run_id,first_seen_at,last_seen_at,tests,exit)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(repo_id,base,command,setup_digest,reporter,identity) DO UPDATE SET last_seen_at=excluded.last_seen_at`);
  for (const identity of input.identities) {
    insert.run(input.repoId, input.base, input.command, input.setupDigest, input.reporter, identity.key, identity.file,
      JSON.stringify(identity.testPath), identity.diagnosticHash, input.source, input.groupId, input.runId, input.at, input.at,
      input.tests ?? null, input.exit ?? null);
  }
}

/** The base run's own shape behind a stored key, for rules that compare test counts (tester #387). */
export function readAcceptanceBaselineShape(store: ControlStore, key: AcceptanceFailureBaselineKey): { tests: number | null; exit: string | null } | null {
  const row = store.db.prepare(`SELECT MAX(tests) AS tests, MAX(exit) AS exit FROM acceptance_failure_baselines
    WHERE repo_id=? AND base=? AND command=? AND setup_digest=? AND reporter=?`)
    .get(key.repoId, key.base, key.command, key.setupDigest, key.reporter) as { tests: number | null; exit: string | null } | undefined;
  return row === undefined ? null : { tests: row.tests === null ? null : Number(row.tests), exit: row.exit === null ? null : String(row.exit) };
}

/** Read only identities recorded for every component of the exact execution key. */
export function readAcceptanceFailureIdentities(store: ControlStore, key: AcceptanceFailureBaselineKey): AcceptanceFailureIdentity[] {
  return store.db.prepare(`SELECT identity,file,test_path_json,diagnostic_hash FROM acceptance_failure_baselines
    WHERE repo_id=? AND base=? AND command=? AND setup_digest=? AND reporter=? ORDER BY identity`)
    .all(key.repoId, key.base, key.command, key.setupDigest, key.reporter).map((row) => ({
      key: String(row.identity), file: String(row.file), testPath: JSON.parse(String(row.test_path_json)) as string[], diagnosticHash: String(row.diagnostic_hash),
    }));
}
