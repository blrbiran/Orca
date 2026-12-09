import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

// #644 R9-2 (master spec §9.14): every store open took the service lock, which spawned `ioreg` for the host identity and
// `ps` for this process's start time -- about 40-60 ms on every CLI command and every test that opens a store. Neither
// value can change within a process, so after the first acquisition no more of those spawns may happen. The start time
// is printed in local time and compared verbatim, so a TZ change must read it again.
const spawned: string[] = [];
vi.mock("node:child_process", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:child_process")>();
  return { ...real, execFileSync: (file: string, ...rest: unknown[]) => { spawned.push(String(file).split("/").pop()!); return (real.execFileSync as (...a: unknown[]) => unknown)(file, ...rest); } };
});
const { acquireServiceLock, machineIdentity } = await import("../../src/service/serviceLock.js");

const freshDir = () => mkdtempSync(join(tmpdir(), "lock-memo-"));
const count = (name: string) => spawned.filter((f) => f === name).length;
const savedTz = process.env.TZ;
afterEach(() => { if (savedTz === undefined) delete process.env.TZ; else process.env.TZ = savedTz; });

describe("service lock: per-process identity and start time", () => {
  it("spawns ioreg and ps at most once across three acquisitions in one process", async () => {
    for (let i = 0; i < 3; i++) (await acquireServiceLock(freshDir())).release();
    machineIdentity();
    expect(count("ps")).toBe(1);
    expect(count("ioreg")).toBe(process.platform === "darwin" ? 1 : 0);
  });

  it("asks ps again when TZ changes, because the owner record holds the local-time text", async () => {
    const before = count("ps");
    process.env.TZ = process.env.TZ === "UTC" ? "Asia/Shanghai" : "UTC";
    (await acquireServiceLock(freshDir())).release();
    (await acquireServiceLock(freshDir())).release();
    expect(count("ps")).toBe(before + 1);
  });
});
