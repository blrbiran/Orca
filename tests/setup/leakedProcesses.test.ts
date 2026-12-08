import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { reapLeakedProcesses } from "./leakedProcesses.js";

const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch { return false; } };

// Orca #644: the per-file teardown (scopeTmpdir.ts) names and kills what a test file left running under its temp root.
describe("a test file's leftover processes (Orca #644)", () => {
  it("names a process still running under the root after the grace, and kills it", async () => {
    const root = mkdtempSync(join(tmpdir(), "leak-"));
    const child = spawn("/bin/sh", ["-c", `sleep 30; : '${root}'`], { detached: true, stdio: "ignore" });
    child.unref();
    try {
      const leaked = await reapLeakedProcesses(root, 300);
      // mutation: reapLeakedProcesses returns [] without listing -> red
      expect(leaked.map((p) => p.pid)).toEqual([child.pid]);
      await new Promise((resolve) => setTimeout(resolve, 200));
      // mutation: drop the SIGKILL -> the shell still lives, red
      expect(alive(child.pid!)).toBe(false);
    } finally {
      try { process.kill(child.pid!, "SIGKILL"); } catch { /* gone */ }
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("does not name a process that exits within the grace, nor one that does not carry the root", async () => {
    const root = mkdtempSync(join(tmpdir(), "leak-"));
    const quick = spawn("/bin/sh", ["-c", `sleep 0.3; : '${root}'`], { stdio: "ignore" });
    const other = spawn("/bin/sh", ["-c", "sleep 5"], { stdio: "ignore" });
    try {
      // mutation: no grace wait (deadline already past) -> the quick one is named, red
      expect(await reapLeakedProcesses(root, 2_000)).toEqual([]);
      expect(alive(other.pid!)).toBe(true);
    } finally {
      other.kill("SIGKILL");
      quick.kill("SIGKILL");
      rmSync(root, { recursive: true, force: true });
    }
  });
});
