import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { userDataSnapshot } from "./relocateUserData.js";
import { loadScaledMs } from "../helpers/loadScale.js";

/**
 * #338 (tester): the Rule 17 guard snapshots the real ~/.orca in setup and afterAll; on a 4.6 GB / 410k-file ~/.orca one
 * snapshot took ~12 s and every file failed the 10 s hook default. Nearly all of those files are run state under
 * `<key>.runs/` and `<key>.workspaces/`. The guard's home here is a temp directory (Rule 17: never the real one).
 */
const home = mkdtempSync(join(tmpdir(), "orca-userdata-bound-"));
const RUN_FILES = 100_000;
beforeAll(() => {
  // 100 workspaces x 1,000 files under one run-state directory, plus a durable store beside it.
  for (let d = 0; d < 100; d += 1) {
    const dir = join(home, "control", "panel.workspaces", `run-${d}`, "repo", "src");
    mkdirSync(dir, { recursive: true });
    for (let f = 0; f < RUN_FILES / 100; f += 1) writeFileSync(join(dir, `f${f}.ts`), "");
  }
  mkdirSync(join(home, "control", "panel", "groups"), { recursive: true });
  writeFileSync(join(home, "control", "panel", "control.sqlite"), "db");
  writeFileSync(join(home, "control", "panel", "groups", "g1.json"), "{}");
}, loadScaledMs(600_000));
afterAll(() => rmSync(home, { recursive: true, force: true }), loadScaledMs(600_000));

describe("the Rule 17 snapshot is bounded by run state, not by its file count (#338)", () => {
  it(`records a run-state directory of ${RUN_FILES} files by its top-level entries, within a bound`, () => {
    const started = performance.now();
    const snapshot = userDataSnapshot(home);
    const elapsed = performance.now() - started;
    // mutation: walk run-state directories file by file -> 100,000 workspace lines, and the walk takes seconds.
    expect(snapshot.filter((line) => line.startsWith("control/panel.workspaces/")).length).toBe(100);
    expect(elapsed).toBeLessThan(2_000);
  });

  it("still names a write to a durable path: a changed store, a new record", () => {
    const before = userDataSnapshot(home);
    expect(before).toContain("control/panel/control.sqlite:2");
    writeFileSync(join(home, "control", "panel", "control.sqlite"), "db-grown");
    expect(userDataSnapshot(home)).not.toEqual(before);
    const grown = userDataSnapshot(home);
    // mutation: treat control/<key>/ as run state too -> a new group record is invisible.
    writeFileSync(join(home, "control", "panel", "groups", "g2.json"), "{}");
    expect(userDataSnapshot(home)).toContain("control/panel/groups/g2.json:2");
    expect(userDataSnapshot(home)).not.toEqual(grown);
  });
});

describe("the Rule 17 snapshot records built releases by their top-level entries (session e0f05c56)", () => {
  const releaseHome = mkdtempSync(join(tmpdir(), "orca-userdata-releases-"));
  beforeAll(() => {
    // Two built releases of 500 files each, as `orca release build` leaves them, and the panel's selection beside them.
    for (const id of ["a-2026-12-20", "b-2026-12-21"]) {
      const dir = join(releaseHome, "panel", "releases", id, "dist");
      mkdirSync(dir, { recursive: true });
      for (let f = 0; f < 500; f += 1) writeFileSync(join(dir, `m${f}.js`), "");
    }
    writeFileSync(join(releaseHome, "panel", "selected.json"), "{}");
  });
  afterAll(() => rmSync(releaseHome, { recursive: true, force: true }));

  it("records one line per release, and still names a new release and a changed selection", () => {
    const before = userDataSnapshot(releaseHome);
    // mutation: drop `panel/releases` from RUNTIME_DIR -> 1,000 release file lines.
    expect(before.filter((line) => line.startsWith("panel/releases/"))).toHaveLength(2);
    expect(before).toContain("panel/selected.json:2");
    mkdirSync(join(releaseHome, "panel", "releases", "c-2026-12-22"));
    const added = userDataSnapshot(releaseHome);
    expect(added.filter((line) => line.startsWith("panel/releases/"))).toHaveLength(3);
    writeFileSync(join(releaseHome, "panel", "selected.json"), "{\"id\":1}");
    expect(userDataSnapshot(releaseHome)).not.toEqual(added);
  });
});
