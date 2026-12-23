import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openControlStore } from "../../src/control/store.js";
import { canonicalFormProblem, isPrunedBody, readCanonicalRecord, writeCanonicalRecord } from "../../src/control/snapshot.js";
import { canonicalBytes } from "../../src/control/canonicalJson.js";
import { runStoreScrub } from "../../src/commands/local/store.js";
import type { CommandIo, ParsedArgs } from "../../src/commands/types.js";
import { printed } from "../helpers/printed.js";

/**
 * The read path proves a record's bytes hash to its id. It does not re-encode the JSON: the only writer already proves
 * canonical form before inserting, and repeating that per request cost 4.43 ms of a 29 ms group read (104 records /
 * 244 KB, measured). These criteria pin what the split promises — and, as a criterion rather than a comment, the one
 * thing it accepts that the old read-side comparison would have refused.
 */
const withStore = async (run: (store: Awaited<ReturnType<typeof openControlStore>>, stateDir: string) => Promise<void>): Promise<void> => {
  const root = mkdtempSync(join(tmpdir(), "orca-record-verify-"));
  try {
    const store = await openControlStore({ stateDir: join(root, "state") });
    // `execution_snapshots.group_id` references `groups.id`; the row only needs to exist, its body is not read here.
    store.transaction(() => store.db.prepare("INSERT INTO groups(id,revision,graph_version,body) VALUES ('g',1,1,'{}')").run());
    await run(store, join(root, "state"));
  }
  finally { rmSync(root, { recursive: true, force: true }); }
};

/** Insert a body under the hash of exactly these bytes, bypassing `writeCanonicalRecord`'s form proof. */
const insertRaw = (db: import("node:sqlite").DatabaseSync, body: string): string => {
  const hash = createHash("sha256").update(Buffer.from(body, "utf8")).digest("hex");
  db.prepare("INSERT INTO execution_snapshots(hash,group_id,body) VALUES (?,?,?)").run(hash, "g", body);
  return hash;
};

const io = (): CommandIo & { out: string[] } => {
  const out: string[] = [];
  return { out, stdout: (t: string) => { out.push(t); }, stderr: () => {}, env: {}, cwd: "/", stdinIsTTY: false };
};
const args = (stateDir: string, json = false): ParsedArgs =>
  ({ global: { controlStateDir: stateDir, json }, flags: {} }) as unknown as ParsedArgs;

describe("a canonical record is verified by its bytes at read time (#644)", () => {
  it("accepts a record whose bytes hash to its id even when the JSON is not canonically encoded", async () => {
    await withStore(async (store, stateDir) => {
      // Valid JSON, hash-correct, but not canonical: key order and spacing differ from the canonical encoding.
      const nonCanonical = '{ "b": 2, "a": 1 }';
      const hash = insertRaw(store.db, nonCanonical);
      expect(canonicalFormProblem(nonCanonical)).not.toBeNull();
      // The read path accepts it: the bytes are the ones the id names. This is the accepted residual risk, stated.
      expect(readCanonicalRecord(store, hash)).toBe(nonCanonical);
      // `store scrub` is where the form proof lives, and it names the record instead of repairing it.
      const sink = io();
      expect(await printed(runStoreScrub, args(stateDir, true), sink)).toBe(1);
      const body = (JSON.parse(sink.out.join("")) as { body: { checked: number; problems: Array<{ hash: string; problem: string }> } }).body;
      expect(body.checked).toBe(1);
      expect(body.problems).toEqual([{ hash, problem: "bytes differ from the canonical encoding of their own JSON" }]);
    });
  });

  it("refuses a single changed byte, because the digest is over exactly the stored bytes", async () => {
    await withStore(async (store) => {
      const body = canonicalBytes({ a: 1, b: [2, 3] }).toString("utf8");
      const hash = createHash("sha256").update(Buffer.from(body, "utf8")).digest("hex");
      writeCanonicalRecord(store, "g", hash, body);
      expect(readCanonicalRecord(store, hash)).toBe(body);
      store.transaction(() => store.db.prepare("UPDATE execution_snapshots SET body=? WHERE hash=?").run(body.replace('"a":1', '"a":9'), hash));
      expect(() => readCanonicalRecord(store, hash)).toThrowError(expect.objectContaining({ code: "recovery-blocked" }));
    });
  });

  it("still refuses a pruned record on the read path and in scrub", async () => {
    await withStore(async (store, stateDir) => {
      const original = canonicalBytes({ big: "x".repeat(40) }).toString("utf8");
      const hash = createHash("sha256").update(Buffer.from(original, "utf8")).digest("hex");
      writeCanonicalRecord(store, "g", hash, original);
      const pruned = JSON.stringify({ of: hash, schema: "orca-pruned-record-v1", rule: "single-call-prompt", prunedAt: 1 });
      store.transaction(() => store.db.prepare("UPDATE execution_snapshots SET body=? WHERE hash=?").run(pruned, hash));
      expect(isPrunedBody(pruned, hash)).toBe(true);
      expect(() => readCanonicalRecord(store, hash)).toThrowError(expect.objectContaining({ code: "recovery-blocked" }));
      const sink = io();
      // A pruned row is a legal row, not a problem: it is skipped, not reported.
      expect(await printed(runStoreScrub, args(stateDir, true), sink)).toBe(0);
      expect((JSON.parse(sink.out.join("")) as { body: { problems: unknown[] } }).body.problems).toEqual([]);
    });
  });

  it("reports a clean store as clean and names nothing", async () => {
    await withStore(async (store, stateDir) => {
      const body = canonicalBytes({ a: 1 }).toString("utf8");
      writeCanonicalRecord(store, "g", createHash("sha256").update(Buffer.from(body, "utf8")).digest("hex"), body);
      const sink = io();
      expect(await printed(runStoreScrub, args(stateDir, true), sink)).toBe(0);
      expect((JSON.parse(sink.out.join("")) as { body: unknown }).body).toMatchObject({ checked: 1, problems: [] });
    });
  });
});