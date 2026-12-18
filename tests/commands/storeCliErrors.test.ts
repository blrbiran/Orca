import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { openControlStore } from "../../src/control/store.js";
import { runRegistered } from "../../src/commands/run.js";
import type { CommandIo } from "../../src/commands/types.js";

const capture = (root: string): CommandIo & { out: string[]; err: string[] } => {
  const out: string[] = [], err: string[] = [];
  return { out, err, stdout: (text) => { out.push(text); }, stderr: (text) => { err.push(text); }, env: { HOME: root }, cwd: root, stdinIsTTY: false };
};
const withRoot = async (run: (root: string) => Promise<void>) => {
  const root = mkdtempSync(join(tmpdir(), "orca-store-errors-"));
  try { await run(root); } finally { rmSync(root, { recursive: true, force: true }); }
};

describe("orca store refusals are envelopes, never stacks (#734)", () => {
  // RED on df38c92b1: the dry-run's ControlError escaped runRegistered (stack on stderr, rc 3, empty stdout under --json).
  // Mutation: drop runRegistered's ControlError branch -> the call rejects, red.
  it("restore --dry-run of a missing snapshot answers one JSON envelope and exits 1", async () => {
    await withRoot(async (root) => {
      const io = capture(root);
      const rc = await runRegistered(["store", "restore", "--dry-run", "--from", join(root, "nope.snapshot"), "--json", "--control-state-dir", join(root, "state")], io);
      expect(rc).toBe(1);
      const body = JSON.parse(io.out.join(""));
      expect(body).toMatchObject({ schema: "orca-cli-response-v1", body: { error: { code: expect.stringMatching(/^store-restore-/) } } });
    });
  });

  // RED on df38c92b1: `store-snapshot-exists: store-snapshot-exists:<path> already exists` (the code twice).
  it("a backup refusal names its code once", async () => {
    await withRoot(async (root) => {
      const stateDir = join(root, "state");
      const store = await openControlStore({ stateDir }); store.close();
      const io = capture(root);
      expect(await runRegistered(["store", "backup", "--name", "one", "--control-state-dir", stateDir], io)).toBe(0);
      expect(await runRegistered(["store", "backup", "--name", "one", "--control-state-dir", stateDir], io)).toBe(1);
      const line = io.err.join("");
      expect(line).toMatch(/^orca: store-snapshot-exists: /);
      expect(line.match(/store-snapshot-exists/g)).toHaveLength(1);
    });
  });
});

describe("orca store backup --name is one path segment (#737)", () => {
  // RED on df38c92b1: --name ../escaped wrote escaped.snapshot and its manifest next to --output, not inside it.
  // Mutation: drop the name check in snapshotStore -> the files land in root/, red.
  it.each(["../escaped", "a/b", ".hidden", ""])("refuses %j and writes nothing", async (name) => {
    await withRoot(async (root) => {
      const stateDir = join(root, "state"), output = join(root, "out");
      const store = await openControlStore({ stateDir }); store.close();
      mkdirSync(output);
      const before = readdirSync(root).sort();
      const io = capture(root);
      expect(await runRegistered(["store", "backup", "--name", name, "--output", output, "--control-state-dir", stateDir], io)).toBe(1);
      expect(io.err.join("")).toMatch(/^orca: store-snapshot-name-invalid: /);
      expect(readdirSync(output)).toEqual([]);
      expect(readdirSync(root).sort()).toEqual(before);
      expect(existsSync(join(root, "escaped.snapshot"))).toBe(false);
    });
  });
});
