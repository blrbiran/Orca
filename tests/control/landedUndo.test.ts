// Landed-undo spec 2026-12-23 (#785): the undo Orca writes for landed work is run here as it is written, never compared as text.
import { execFileSync } from "node:child_process";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { landedUndoOf, unchangedUndoOf } from "../../src/control/landedUndo.js";
import type { DriverRun } from "../../src/control/driverCore.js";
import { normalizeAgentEntry } from "../../src/control/runLedger.js";
import { driverHarness, git } from "./fixtures/driverHarness.js";
import { folderState, placementWorld } from "./fixtures/dirPlacementWorld.js";
import { loadScaledMs } from "../helpers/loadScale.js";

const entry = { question: "q", chose: "c", alternatives: [{ option: "o", why_not: "w" }], because: "b", scope: "task", kind: "interface" };
/** What follows the words that say where to run it. */
const commandOf = (how: string): string => how.slice(how.search(/git revert|v="/));
const sh = (cwd: string, command: string, env: NodeJS.ProcessEnv = {}): void => {
  execFileSync("sh", ["-c", command], { cwd, stdio: "pipe", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t", ...env } });
};
const accepted = (how: string): boolean => normalizeAgentEntry(entry, { ledgerRun: "r", entryIndex: 0, at: "t", evidence: ["e"], undo: { how } }).ok;

describe("the undo of landed work", { timeout: loadScaledMs(60_000) }, () => {
  it("in a repository: the ledger's command takes the task out of the group branch and of a branch it was delivered to", async () => {
    const t = await driverHarness([{ taskId: "a" }], { decisions: () => [entry] }); try {
      const before = git(t.repo, "rev-parse", "HEAD^{tree}");
      const start = git(t.repo, "rev-parse", "HEAD");
      const runId = await t.claim();
      await t.until(t.driver(), () => ["landed", "settled"].includes(t.body(runId).state));
      const landed = git(t.repo, "rev-parse", "orca/g");
      const line = JSON.parse(git(t.repo, "show", `${landed}:.decisions/${runId}.jsonl`)) as { undo: { how: string } };
      const delivered: Record<string, () => void> = {
        "the group branch": () => git(t.repo, "checkout", "-q", "-B", "u1", landed),
        "a merge": () => { git(t.repo, "checkout", "-q", "-B", "u2", start); git(t.repo, "-c", "user.name=t", "-c", "user.email=t@t", "merge", "-q", "--no-ff", "--no-edit", "orca/g"); },
        "a squash": () => { git(t.repo, "checkout", "-q", "-B", "u3", start); git(t.repo, "merge", "-q", "--squash", "orca/g"); git(t.repo, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "delivered"); },
      };
      for (const [name, deliver] of Object.entries(delivered)) {
        deliver();
        expect(git(t.repo, "rev-parse", "HEAD^{tree}"), name).not.toBe(before);
        sh(t.repo, commandOf(line.undo.how));
        expect(git(t.repo, "rev-parse", "HEAD^{tree}"), name).toBe(before);
      }
    } finally { await t.h.dispose(); }
  });

  it("in a folder: the command restores what the task changed, and refuses without a change once the person edited it", async () => {
    const w = await placementWorld({ "a.txt": "one\n", "gone.txt": "kept\n", "sub/b.txt": "b\n" }); try {
      await w.place();
      const files = (): string => JSON.stringify(Object.entries(folderState(w.folder)).map(([path, state]) => [path, state.split(" ").at(-1)]));
      const before = files();
      const message = `work\n\nOrca-Run: run-x`;
      const commit = w.commitOn(w.tip(), { "a.txt": "two\n", "gone.txt": null, "new/c.txt": "c\n", ".decisions/run-x.jsonl": "{}\n" }, message);
      w.git(["update-ref", "refs/heads/orca/g", commit]);
      const how = landedUndoOf(w.store, { groupId: "g", runId: "run-x" } as DriverRun).how;
      expect(how).toContain(`in the folder ${w.folder}: `);
      expect(accepted(how)).toBe(true);
      const apply = (): void => {
        writeFileSync(join(w.folder, "a.txt"), "two\n"); rmSync(join(w.folder, "gone.txt"), { force: true });
        execFileSync("mkdir", ["-p", join(w.folder, "new")]); writeFileSync(join(w.folder, "new/c.txt"), "c\n");
      };
      apply();
      // The folder may sit inside someone's repository; git apply must not take its paths from there.
      execFileSync("git", ["init", "-q", w.root]);
      sh(w.folder, commandOf(how), w.env);
      expect(files()).toBe(before);
      apply();
      writeFileSync(join(w.folder, "a.txt"), "mine\n");
      expect(() => sh(w.folder, commandOf(how), w.env)).toThrow();
      expect([readFileSync(join(w.folder, "a.txt"), "utf8"), readFileSync(join(w.folder, "new/c.txt"), "utf8")]).toEqual(["mine\n", "c\n"]);
    } finally { await w.dispose(); }
  });

  it("over several directories: each written one is named with its own kind of undo, the others are not", async () => {
    const w = await placementWorld({ "a.txt": "one\n" }); try {
      const group = { groupId: "g", multiDir: { project: "p", landing: null, dirs: [
        { key: "main", repoId: "r1", kind: "repo" }, { key: "lib", repoId: "r2", kind: "repo" }, { key: "notes", repoId: "r3", kind: "dir", dirWorkspace: w.frozen },
      ] } };
      w.store.db.prepare("UPDATE groups SET body=? WHERE id='g'").run(JSON.stringify({ ...w.body(), dirWorkspace: undefined, ...group }));
      const run = { groupId: "g", runId: "run-x", drive: { dirs: [{ key: "lib", attemptSha: "a".repeat(40) }, { key: "notes", attemptSha: "b".repeat(40) }, { key: "main", attemptSha: null }] } } as unknown as DriverRun;
      const how = landedUndoOf(w.store, run).how;
      expect(how.split("\nand ").map((part) => part.slice(0, part.search(/git revert|v="/)))).toEqual([
        "in the repository lib, on the branch that holds this work (orca/g, or the branch it was delivered to): ", `in the folder ${w.folder}: `]);
      expect(accepted(how)).toBe(true);
    } finally { await w.dispose(); }
  });

  it("nothing changed: accepted with the controller's proof, and without one by the command that shows it", () => {
    const run = { groupId: "g", runId: "r", drive: { base: "a".repeat(40), attemptSha: "b".repeat(40), noChange: null } } as unknown as DriverRun;
    expect(unchangedUndoOf(run).noChange).toBeUndefined();
    expect(accepted(unchangedUndoOf(run).how)).toBe(true);
  });
});
