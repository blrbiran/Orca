// 2026-12-03: four gates failed in teardown with `ENOTEMPTY: directory not empty, rmdir '…/os-<x>/s'` (and the
// `control/proj-<id>` default state dir). Instrumented in a clone, the entry left in the directory was always
// artifacts-size.json(.tmp): the panel's first pump starts the artifacts size measurement (never awaited by the pump), and
// close() resolved before it wrote, so the write landed in a state directory the test was already removing. A panel that
// has closed must leave nothing still writing into its state directory -- a caller (a test's teardown, or the next process
// that takes the store) acts on that directory next.
import { readdir } from "node:fs/promises";
import { describe, expect, it, vi } from "vitest";
import { ARTIFACTS_SIZE_FILE } from "../../src/control/artifactsSizeCache.js";
import { boot, untrackSocketPanel, useSocketPanels, workspace } from "./fixtures/socketPanel.js";

// The walk is made slow so the measurement is certainly still in flight when close() is called: without the delay the
// race is the one the gates hit, real but load-dependent.
vi.mock("../../src/control/diskUsage.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../src/control/diskUsage.js")>();
  return { ...real, directorySize: async (...args: Parameters<typeof real.directorySize>) => {
    await new Promise((resolve) => setTimeout(resolve, 300));
    return real.directorySize(...args);
  } };
});

useSocketPanels();

describe("a panel's close() and its off-pump writers", () => {
  it("close() resolves only after the artifacts size measurement the first pump started has written", async () => {
    const w = await workspace();
    const panel = await boot(w);
    // Read at once: the measurement is still walking (300 ms), so nothing is written yet.
    expect(await readdir(w.state)).not.toContain(ARTIFACTS_SIZE_FILE);
    await panel.close(); untrackSocketPanel(panel);
    // mutation: server.ts `closed` calls control?.close() without waiting on it (or controlAssembly's close drops
    // `return artifactsSizer.stop()`) -> close() resolves while the walk is still sleeping, the file is not there, red here.
    const after = await readdir(w.state);
    expect(after).toContain(ARTIFACTS_SIZE_FILE);
    expect(after).not.toContain(`${ARTIFACTS_SIZE_FILE}.tmp`);
  });
});
