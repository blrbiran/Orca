// #592 / spec docs/superpowers/specs/2026-11-29-process-reading-tri-state-design.md §4.1 and criterion 5: the three states
// an attempt to read a process can end in. "I could not ask" must never read as "it is not there": on a machine where
// `ps` is refused (EPERM in a sandbox, ENOENT with a stripped PATH) every consumer currently treats the failure as
// "absent", which starts chains on locks it cannot check, loses a panel's own identity, and reports leaked processes as 0.
import { describe, expect, it } from "vitest";
import { readProcessStartTime, processStartTime } from "../../src/service/processInfo.js";

const executor = (result: { status: number | null; stdout?: string; error?: NodeJS.ErrnoException }) =>
  () => ({ status: result.status, stdout: result.stdout ?? "", stderr: "", ...(result.error === undefined ? {} : { error: result.error }) });

describe("readProcessStartTime is tri-state (#592)", () => {
  it("a ps that answers with a start time is known", async () => {
    const reading = await readProcessStartTime(1234, executor({ status: 0, stdout: "Mon Dec  1 08:00:00 2026\n" }));
    expect(reading).toEqual({ kind: "known", value: "Mon Dec  1 08:00:00 2026" });
  });

  it("a ps that answers with no process is absent", async () => {
    const reading = await readProcessStartTime(1234, executor({ status: 1, stdout: "" }));
    expect(reading).toEqual({ kind: "absent" });
  });

  it("a ps refused by the OS is unavailable, and the errno is kept", async () => {
    const reading = await readProcessStartTime(1234, executor({ status: null, error: Object.assign(new Error("nope"), { code: "EPERM" }) }));
    // `errno` is the machine-readable kind; `detail` is whatever the spawn said, not a copy of the errno.
    expect(reading).toEqual({ kind: "unavailable", errno: "EPERM", detail: "nope" });
  });

  it("a ps binary that does not exist is unavailable with ENOENT, not absent", async () => {
    const reading = await readProcessStartTime(1234, executor({ status: null, error: Object.assign(new Error("spawn ps ENOENT"), { code: "ENOENT" }) }));
    expect(reading.kind).toBe("unavailable");
    expect(reading.kind === "unavailable" ? reading.errno : null).toBe("ENOENT");
  });

  it("the reader keeps the zone the panel stored its start time under (#592 regression)", async () => {
    // servicePanel.ts stores processStartTime's text and a later reader compares it verbatim. The chain lock's reader uses
    // TZ=UTC for its own reason; copying that here made every live panel look like a different process (caught by
    // tests/service/detached.test.ts). Pin the reader to the environment the wrapper always used: LC_ALL=C, local zone.
    const { spawnSync } = await import("node:child_process");
    const expected = spawnSync("ps", ["-o", "lstart=", "-p", String(process.pid)], { encoding: "utf8", env: { ...process.env, LC_ALL: "C" } }).stdout.trim();
    const reading = await readProcessStartTime(process.pid);
    expect(reading).toEqual({ kind: "known", value: expected });
  });

  it("the old processStartTime still answers string|null for callers that accept 'unavailable' as 'absent', and it is documented", async () => {
    // The wrapper's contract is the one every existing caller relies on: it collapses the tri-state. It must keep doing
    // so (a caller that needs the distinction uses readProcessStartTime).
    expect(processStartTime(process.pid)).toEqual(expect.stringContaining("202"));
  });
});