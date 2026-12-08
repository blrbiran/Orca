import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";

/**
 * Orca #644 (2026-12-08): a test file must not leave a live process behind. Measured that day: twelve processes started
 * by earlier test runs were still alive five days later -- eight ccloop workers polling a removed source directory, a fake
 * ccmem looping on a file its removed root would never hold, three ccmem daemons -- together ~10 CPU-hours.
 *
 * Every process a test file starts carries the file's scoped temp root somewhere in its argv (a source dir, a script, a
 * data root), so the root names the file's leftovers. This waits for them to go, then kills what is left and names it.
 */
export interface LeakedProcess { pid: number; command: string }

function under(root: string): LeakedProcess[] {
  const roots = new Set([root]);
  try { roots.add(realpathSync(root)); } catch { /* already gone */ }
  let listing: string;
  try {
    listing = execFileSync("ps", ["-A", "-ww", "-o", "pid=,args="], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  } catch {
    return []; // no ps (or not allowed): this guard has nothing to say, the leak checks of the gate still run
  }
  const found: LeakedProcess[] = [];
  for (const line of listing.split("\n")) {
    const match = /^\s*(\d+)\s+(.*)$/.exec(line);
    if (match === null) continue;
    const pid = Number(match[1]);
    if (pid === process.pid || pid === process.ppid) continue;
    const command = match[2]!;
    if (command.startsWith("ps ")) continue;
    for (const r of roots) if (command.includes(r)) { found.push({ pid, command: command.slice(0, 300) }); break; }
  }
  return found;
}

export async function reapLeakedProcesses(root: string, graceMs = 3_000): Promise<LeakedProcess[]> {
  const deadline = Date.now() + graceMs;
  let left = under(root);
  while (left.length > 0 && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    left = under(root);
  }
  for (const { pid } of left) {
    try { process.kill(pid, "SIGKILL"); } catch { /* exited meanwhile */ }
  }
  return left;
}
