// Tester #717: a committed checkpoint's identity is its stored bytes -- the file equals the row's body and hashes to the
// row's hash -- whichever writer produced it. Rows from both historical byte forms (canonicalBytes from the handoff settle,
// JSON.stringify from commitCandidate) keep verifying through the one helper every reader uses. RED on 3e40f67f: the
// helper did not exist (each reader re-implemented the check; assertPredecessor compared sha256Canonical instead).
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { canonicalBytes } from "../../src/control/canonicalJson.js";
import { persistCheckpoint } from "../../src/control/checkpoints.js";
import { committedCheckpoint } from "../../src/control/committedCheckpoint.js";
import type { Candidate } from "../../src/control/types.js";
import { openTestStore } from "./fixtures/store.js";

const sha = (bytes: Buffer): string => createHash("sha256").update(bytes).digest("hex");
const ref = (n: string) => ({ artifactId: `art-${n}`, hash: n.repeat(64) });
const candidate = (checkpointId: string): Candidate => ({
  groupId: "g", workItemId: "a", taskId: "a", runId: "run-1", generation: 1, graphVersion: 1, targetVersion: 1, checkpointId,
  usageHighWater: 0, result: "partial", artifacts: [ref("1")], snapshot: ref("2"), missing: [], unresolvedRequestIds: [],
  terminalOutcome: "exhausted", stopProof: null, handoff: ref("3"),
});
// The rows alone are under test; no run row is needed for the identity check, so the runs foreign key is off here.
const open = async () => { const h = await openTestStore(); h.store.db.exec("PRAGMA foreign_keys=OFF"); return h; };
const forms = { canonical: (c: Candidate) => canonicalBytes(c), "JSON.stringify": (c: Candidate) => Buffer.from(JSON.stringify(c)) } as const;

describe("tester #717: one checkpoint identity, whichever writer stored it", () => {
  it.each(Object.keys(forms) as Array<keyof typeof forms>)("a %s row verifies by its stored bytes; a changed body or file is refused", async (form) => {
    const h = await open(); try {
      const c = candidate(`cp-${form === "canonical" ? "c" : "j"}`), bytes = forms[form](c);
      // The two forms really differ (key order), so a reader that re-serialised one way would refuse the other.
      expect(forms.canonical(c).equals(forms["JSON.stringify"](c))).toBe(false);
      const dir = join(h.store.stateDir, "checkpoints", c.runId);
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      writeFileSync(join(dir, `${c.checkpointId}.json`), bytes, { mode: 0o600 });
      h.store.db.prepare("INSERT INTO checkpoints(id,run_id,hash,body) VALUES (?,?,?,?)").run(c.checkpointId, c.runId, sha(bytes), bytes.toString("utf8"));
      const read = committedCheckpoint(h.store, c.runId, c.checkpointId);
      expect(read.hash).toBe(sha(bytes));
      expect(read.bytes.equals(bytes)).toBe(true);
      expect(read.candidate).toEqual(c);
      // The resume bundle used to hash JSON.stringify(JSON.parse(file)); for both forms that is these same bytes, so the
      // bundle's `checkpoint-<hash>` id does not move now that it uses the stored bytes directly.
      expect(sha(Buffer.from(JSON.stringify(JSON.parse(bytes.toString()))))).toBe(read.hash);
      h.store.db.prepare("UPDATE checkpoints SET body=? WHERE id=?").run(`${bytes.toString("utf8")}\n`, c.checkpointId);
      expect(() => committedCheckpoint(h.store, c.runId, c.checkpointId)).toThrow(/checkpoint-hash-mismatch/);
    } finally { await h.dispose(); }
  });

  // One writer: the stored bytes are what the row holds. Mutation: make persistCheckpoint write canonicalBytes while
  // returning JSON.stringify's body -> the committed read refuses: red.
  it("the one writer's file, row body and hash agree, and a re-persist of the same candidate is idempotent", async () => {
    const h = await open(); try {
      const c = candidate("cp-w");
      const written = await persistCheckpoint(h.store, c);
      expect(await persistCheckpoint(h.store, c)).toEqual(written);
      h.store.db.prepare("INSERT INTO checkpoints(id,run_id,hash,body) VALUES (?,?,?,?)").run(written.checkpointId, c.runId, written.hash, written.body);
      expect(committedCheckpoint(h.store, c.runId, c.checkpointId)).toMatchObject({ hash: written.hash, candidate: c });
    } finally { await h.dispose(); }
  });

  // A file left by the earlier canonical writer (crash between file and row, then upgrade) is the same candidate in another
  // byte form: the writer adopts its bytes rather than refusing checkpoint-id-conflict. Mutation: drop the equal-candidate
  // branch in persistCheckpoint -> checkpoint-id-conflict: red.
  it("a same-candidate file in the other byte form is adopted, not a conflict; another candidate still conflicts", async () => {
    const h = await open(); try {
      const c = candidate("cp-old"), old = canonicalBytes(c), dir = join(h.store.stateDir, "checkpoints", c.runId);
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      writeFileSync(join(dir, `${c.checkpointId}.json`), old, { mode: 0o600 });
      expect(await persistCheckpoint(h.store, c)).toEqual({ checkpointId: c.checkpointId, hash: sha(old), body: old.toString("utf8") });
      await expect(persistCheckpoint(h.store, { ...c, usageHighWater: 1 })).rejects.toMatchObject({ code: "checkpoint-id-conflict" });
    } finally { await h.dispose(); }
  });
});
