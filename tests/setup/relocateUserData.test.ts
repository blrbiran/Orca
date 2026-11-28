import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { userDataSnapshot, externalWriterNote } from "./relocateUserData.js";

// #315: a running panel writes its own logs and pid/lock files under ~/.orca/panel every driver round, which used to make
// every test file red while the tests themselves passed. The guard excludes those runtime files and nothing else.
const root = mkdtempSync(join(tmpdir(), "orca-userdata-guard-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("the Rule 17 user-data snapshot (#315)", () => {
  it("ignores the panel's runtime files but still names a test write", () => {
    mkdirSync(join(root, "panel", "logs"), { recursive: true });
    mkdirSync(join(root, "control"), { recursive: true });
    writeFileSync(join(root, "panel", "logs", "panel.err.log"), "grown");
    writeFileSync(join(root, "panel", "panel.json"), "{}");
    writeFileSync(join(root, "panel", "panel.lock"), "{}");
    writeFileSync(join(root, "panel", "service.env"), "A=1\n");
    writeFileSync(join(root, "control", "control.sqlite"), "db");
    const before = userDataSnapshot(root);
    expect(before).toContain("control/control.sqlite:2");
    // A file the panel writes only at install stays guarded.
    expect(before).toContain("panel/service.env:4");
    expect(before.join("\n")).not.toContain("panel/logs");
    expect(before.join("\n")).not.toContain("panel/panel.json");
    expect(before.join("\n")).not.toContain("panel/panel.lock");
    // mutation: stop walking control/ -> the next assertion has nothing to find.
    writeFileSync(join(root, "control", "written-by-test"), "x");
    expect(userDataSnapshot(root)).not.toEqual(before);
  });

  // #338 replaced this criterion (it pinned files deep inside control/panel.runs/<run>/control/): run directories are now
  // recorded by their top-level entries only, which also hides #315's accept-claim file. What stays pinned: a run that a
  // test creates still shows, and a write inside an existing run (the panel's own run state) does not.
  it("a run directory is compared by its top-level entries: a new run shows, the panel's writes inside a run do not", () => {
    const runId = "run-11111111-2222-4333-8444-555555555555";
    const claimId = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
    const control = join(root, "control", "panel.runs", runId, "control");
    mkdirSync(control, { recursive: true });
    const before = userDataSnapshot(root);
    expect(before.some((line) => line.startsWith(`control/panel.runs/${runId}:dir:`))).toBe(true);
    for (const file of [`accepted.lock.${claimId}`, "accepted.json"]) writeFileSync(join(control, file), "x");
    expect(userDataSnapshot(root)).toEqual(before);
    mkdirSync(join(root, "control", "panel.runs", "run-from-a-test"));
    expect(userDataSnapshot(root)).not.toEqual(before);
  });

  // #588: the same root cause as #315 and #338 for the third time. service-lock, recovery-lock, retired-lock-*, the
  // control socket and sqlite's -wal/-shm are all written by a running panel (or by a recovery), never by a test, and
  // a name whitelist kept missing one. They are classified by shape now, and a test write stays visible.
  it("runtime artifacts of a running store are excluded by shape, and a test write beside them still shows (#588)", () => {
    const panel = join(root, "panel");
    mkdirSync(join(panel, "service-lock"), { recursive: true });
    mkdirSync(join(panel, "retired-lock-2f1c"), { recursive: true });
    writeFileSync(join(panel, "service-lock", "owner.json"), "{}");
    writeFileSync(join(panel, "retired-lock-2f1c", "owner.json"), "{}");
    writeFileSync(join(panel, "control.sock"), "");
    writeFileSync(join(root, "control.sqlite-wal"), "wal");
    writeFileSync(join(root, "control.sqlite-shm"), "shm");
    const before = userDataSnapshot(root);
    // The panel rewrites all of them between two snapshots.
    writeFileSync(join(panel, "service-lock", "owner.json"), '{"pid":1}');
    writeFileSync(join(panel, "retired-lock-2f1c", "owner.json"), '{"pid":2}');
    writeFileSync(join(panel, "control.sock"), "bound");
    writeFileSync(join(root, "control.sqlite-wal"), "wal2");
    writeFileSync(join(root, "control.sqlite-shm"), "shm2");
    expect(userDataSnapshot(root)).toEqual(before);
    // mutation: classify one more name than the store writes -> the write below stops being visible.
    writeFileSync(join(root, "person"), "not a directory");
    writeFileSync(join(panel, "a-test-wrote-this"), "x");
    expect(userDataSnapshot(root)).not.toEqual(before);
  });

  // #588: a red snapshot must say whether another process could have written it. No diff, no note; a live pid in the
  // store's lock record is named; a dead pid is not invented.
  it("notes a live owner pid as the external writer, and nothing when there is no diff (#588)", () => {
    const owner = join(root, "owner-live.json");
    writeFileSync(owner, JSON.stringify({ pid: process.pid }));
    expect(externalWriterNote([], owner)).toBe("");
    const note = externalWriterNote(["control/records/x.json:3"], owner);
    expect(note).toContain(`pid ${process.pid}`);
    expect(note).toContain("control/records/x.json:3");
    const dead = join(root, "owner-dead.json");
    writeFileSync(dead, JSON.stringify({ pid: 2 ** 22 + 12345 }));
    expect(externalWriterNote(["control/records/x.json:3"], dead)).toBe("");
    expect(externalWriterNote(["x"], join(root, "absent.json"))).toBe("");
  });
});
