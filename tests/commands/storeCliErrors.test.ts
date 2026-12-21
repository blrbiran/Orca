import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { openControlStore } from "../../src/control/store.js";
import { manifestPathFor, snapshotStore } from "../../src/control/storeSnapshot.js";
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

describe("orca store backup keeps the newest automatic snapshots (#725)", () => {
  it("reserves the generated timestamp shape and suggests a name the user can keep", async () => {
    await withRoot(async (root) => {
      const stateDir = join(root, "state");
      (await openControlStore({ stateDir })).close();
      const io = capture(root);
      const name = "control-2020-01-01T00-00-00-000Z";
      const before = readdirSync(stateDir).sort();
      expect(await runRegistered(["store", "backup", "--name", name, "--control-state-dir", stateDir], io)).toBe(1);
      expect(io.err.join("")).toMatch(/store-snapshot-name-invalid: .*reserved.*backup-/);
      expect(readdirSync(stateDir).sort()).toEqual(before);
      expect(await runRegistered(["store", "backup", "--name", `backup-${name}`, "--control-state-dir", stateDir], io)).toBe(0);
    });
  });

  it("keeps an ambiguous v1 manual pair restorable while rotating a known automatic pair", async () => {
    await withRoot(async (root) => {
      const stateDir = join(root, "state");
      (await openControlStore({ stateDir })).close();
      // This is the on-disk layout an older CLI wrote for a timestamp-shaped --name.
      const old = snapshotStore(stateDir, stateDir, { reason: "manual", now: () => new Date("2020-01-01T00:00:00.000Z") });
      const { retention: _retention, ...v1 } = old.manifest as typeof old.manifest & { retention?: string };
      writeFileSync(manifestPathFor(old.path), JSON.stringify(v1));
      const automatic = snapshotStore(stateDir, stateDir, { reason: "migration", now: () => new Date("2020-01-02T00:00:00.000Z") });
      const target = ["--control-state-dir", stateDir];
      for (let i = 0; i < 4; i += 1) {
        expect(await runRegistered(["store", "backup", ...target], capture(root))).toBe(0);
      }
      expect(existsSync(automatic.path)).toBe(false);
      expect(existsSync(manifestPathFor(automatic.path))).toBe(false);
      expect(existsSync(old.path)).toBe(true);
      expect(existsSync(manifestPathFor(old.path))).toBe(true);
      const list = capture(root);
      expect(await runRegistered(["store", "list", "--json", ...target], list)).toBe(0);
      expect(JSON.parse(list.out.join("")).body.snapshots).toContainEqual(expect.objectContaining({ file: old.path, kind: "named", reason: "manual" }));
      expect(await runRegistered(["store", "restore", "--dry-run", "--from", old.path, ...target], capture(root))).toBe(0);
    });
  });

  it.each(["symlink", "case alias"])("uses directory identity for %s output", async (kind, context) => {
    await withRoot(async (root) => {
      const stateDir = join(root, "state"), outside = join(root, "outside");
      const alias = join(root, kind === "symlink" ? "alias" : "STATE");
      (await openControlStore({ stateDir })).close();
      mkdirSync(outside);
      if (kind === "symlink") symlinkSync(stateDir, alias);
      else if (!existsSync(alias)) context.skip("case-sensitive test volume");
      const old = snapshotStore(stateDir, stateDir, { reason: "migration", now: () => new Date("2020-01-01T00:00:00.000Z") });
      for (const day of [2, 3, 4]) snapshotStore(stateDir, stateDir, { reason: "migration", now: () => new Date(Date.UTC(2020, 0, day)) });
      const target = ["--json", "--control-state-dir", stateDir];
      const backup = async (flags: string[]) => {
        const io = capture(root);
        expect(await runRegistered(["store", "backup", ...flags, ...target], io)).toBe(0);
        return JSON.parse(io.out.join("")).body;
      };
      expect(await backup(["--output", outside])).toMatchObject({ manifest: { retention: "named" }, pruned: { removed: [] } });
      expect(await backup(["--name", "keep"])).toMatchObject({ manifest: { retention: "named" }, pruned: { removed: [] } });
      expect(existsSync(old.path)).toBe(true);
      expect(await backup(["--output", alias])).toMatchObject({ manifest: { retention: "automatic" }, pruned: { removed: expect.arrayContaining([old.path, manifestPathFor(old.path)]) } });
      expect(existsSync(old.path)).toBe(false);
      expect(existsSync(manifestPathFor(old.path))).toBe(false);
      expect(readdirSync(stateDir).filter((name) => /^control-.*\.snapshot$/.test(name))).toHaveLength(3);
      expect(existsSync(join(stateDir, "keep.snapshot"))).toBe(true);
    });
  });
  // Red on the base (seven auto pairs stay). Mutation: prune after a --name or --output backup -> the named one or the
  // other directory loses files, red.
  // Store-copies spec 2026-12-20 R6 (criteria rewrite authorised 2026-12-20): three automatic copies.
  it("an auto backup prunes to three; a named one and one written elsewhere prune nothing", async () => {
    await withRoot(async (root) => {
      const stateDir = join(root, "state"), other = join(root, "other");
      const store = await openControlStore({ stateDir }); store.close();
      mkdirSync(other);
      const io = capture(root);
      expect(await runRegistered(["store", "backup", "--name", "mine", "--control-state-dir", stateDir], io)).toBe(0);
      for (let i = 0; i < 7; i += 1) {
        expect(await runRegistered(["store", "backup", "--control-state-dir", stateDir], io)).toBe(0);
        await new Promise((resolve) => setTimeout(resolve, 5)); // distinct millisecond stamps
      }
      for (let i = 0; i < 2; i += 1) { expect(await runRegistered(["store", "backup", "--output", other, "--control-state-dir", stateDir], io)).toBe(0); await new Promise((resolve) => setTimeout(resolve, 5)); }
      const auto = readdirSync(stateDir).filter((name) => /^control-.*\.snapshot$/.test(name));
      expect(auto).toHaveLength(3);
      expect(readdirSync(stateDir)).toContain("mine.snapshot");
      expect(readdirSync(other).filter((name) => name.endsWith(".snapshot"))).toHaveLength(2);
      expect(io.out.join("")).toContain("removed 1 older automatic copy (keeps the newest 3 and the last 2 release switches");
    });
  });
});
