// The machine-wide gate lock is a FIFO queue, not a race (spec 2026-12-09-test-dedup-tool-design.md §16.2 item 1).
// Round eight's evidence run released the lock after every vitest call and took it again within milliseconds, while a
// waiting `npm test` polled every 2 s: other agents' gates waited about an hour (§15.5). These criteria run real
// processes against a lock path of their own, never the machine's.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { loadScaledMs } from "../helpers/loadScale.js";

const shared = pathToFileURL(resolve("scripts/gateShared.mjs")).href;
const work = mkdtempSync(join(tmpdir(), "gate-queue-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

// A child that takes the lock, appends `<name>` to the events file, and releases. With `again`, it holds the lock until
// <go> exists, releases, and immediately asks again (the evidence tool's pattern), appending `<name>2`.
const child = (lockPath: string, events: string, name: string, again = false) => `
import { acquireGateLock, releaseGateLock } from ${JSON.stringify(shared)};
import { appendFileSync, existsSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
const lockPath = ${JSON.stringify(lockPath)};
const fail = (m) => { console.error(m); process.exit(3); };
await acquireGateLock({ lockPath, root: "t", prefix: "t", fail });
appendFileSync(${JSON.stringify(events)}, ${JSON.stringify(name)} + "\\n");
if (${again}) {
  while (!existsSync(${JSON.stringify(events + ".go")})) await sleep(50);
  releaseGateLock(lockPath);
  await acquireGateLock({ lockPath, root: "t", prefix: "t", fail });
  appendFileSync(${JSON.stringify(events)}, ${JSON.stringify(name + "2")} + "\\n");
}
releaseGateLock(lockPath);
`;
const start = (code: string) => {
  const p = spawn(process.execPath, ["--input-type=module", "-e", code], { stdio: ["ignore", "pipe", "pipe"] });
  const done = new Promise<number>((r) => p.on("close", (c) => r(c ?? -1)));
  return { p, done };
};
async function until(check: () => boolean, ms = 20_000) {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error("condition not reached");
    await new Promise((r) => setTimeout(r, 50));
  }
}
const lines = (f: string) => (existsSync(f) ? readFileSync(f, "utf8").trim().split("\n").filter(Boolean) : []);

describe("gate lock queue (spec §16.2 item 1)", () => {
  it("a gate that queued while the lock was held runs before the holder's next run", async () => {
    const dir = join(work, "fifo");
    mkdirSync(dir);
    const lockPath = join(dir, "gate.lock");
    const events = join(dir, "events");
    const holder = start(child(lockPath, events, "H", true));
    await until(() => lines(events).includes("H"));
    const waiter = start(child(lockPath, events, "W"));
    // The waiter's ticket is in the queue before the holder releases.
    await until(() => existsSync(`${lockPath}.queue`) && readdirSync(`${lockPath}.queue`).length >= 1);
    writeFileSync(`${events}.go`, "");
    expect(await holder.done).toBe(0);
    expect(await waiter.done).toBe(0);
    expect(lines(events)).toEqual(["H", "W", "H2"]);
  }, loadScaledMs(60_000));

  it("a ticket whose process is dead, or which was not rewritten for 60 s, does not block the queue", async () => {
    const dir = join(work, "stale");
    mkdirSync(dir);
    const lockPath = join(dir, "gate.lock");
    const queue = `${lockPath}.queue`;
    mkdirSync(queue, { mode: 0o700 });
    const dead = spawnSync(process.execPath, ["-e", "0"]).pid!; // exited: its pid is not running
    writeFileSync(join(queue, `${"1".padStart(15, "0")}-${dead}`), `${dead}\n`);
    // A live pid (this test's own) whose ticket went silent: what a reused pid would look like.
    const silent = join(queue, `${"2".padStart(15, "0")}-${process.pid}`);
    writeFileSync(silent, `${process.pid}\n`);
    const old = (Date.now() - 120_000) / 1000;
    utimesSync(silent, old, old);
    const events = join(dir, "events");
    const w = start(child(lockPath, events, "W"));
    expect(await w.done).toBe(0);
    expect(lines(events)).toEqual(["W"]);
    expect(existsSync(lockPath)).toBe(false);
  }, loadScaledMs(60_000));

  it("refuses a queue that is a symlink or writable by others, rather than racing (Rule 17)", async () => {
    const dir = join(work, "unsafe");
    mkdirSync(dir);
    mkdirSync(join(dir, "elsewhere"), { mode: 0o700 });
    const lockPath = join(dir, "gate.lock");
    symlinkSync(join(dir, "elsewhere"), `${lockPath}.queue`);
    const w = start(child(lockPath, join(dir, "events"), "W"));
    expect(await w.done).toBe(3);
    expect(readdirSync(join(dir, "elsewhere"))).toEqual([]);
    expect(existsSync(lockPath)).toBe(false);
  }, loadScaledMs(60_000));
});
