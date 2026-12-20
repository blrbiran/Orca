import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { findCovering } from "../../src/checkpoint/covering.js";
import { runIdFor } from "../../src/checkpoint/schema.js";
import { checkpointFixture, putCheckpoint, storeOf } from "../helpers/checkpoint.js";
import { SESSION } from "../helpers/transcript.js";

const tempDir = () => mkdtemp(join(tmpdir(), "orca-covering-"));
const OWN = "orca-dev-0a1b2c3d.json";
const BAND2 = { kind: "reading" as const, level: 460_000, windowTokens: 1_000_000, t1: 330_000, t2: 450_000, band: 2 as const };

describe("findCovering (D spec 9 item 10; spec 2026-12-20 D4: the session's own file only)", () => {
  it("returns the band of this session's checkpoint", async () => {
    const repo = await tempDir();
    const own = await putCheckpoint(repo, OWN, checkpointFixture({ level: BAND2 }));
    expect(await findCovering(storeOf(repo), SESSION)).toEqual({ covering: { path: own, band: 2 }, problems: [] });
  });

  it("a file under this run id that names another session covers nothing", async () => {
    const repo = await tempDir();
    await putCheckpoint(repo, OWN, checkpointFixture({ sessionRef: "0a1b2c3d-ffff-4000-8000-000000000000", level: BAND2 }));
    expect(await findCovering(storeOf(repo), SESSION)).toEqual({ covering: null, problems: [] });
  });

  it("a band-0 or no-reading checkpoint covers nothing", async () => {
    for (const level of [{ ...BAND2, level: 10, band: 0 as const }, { kind: "no-reading" as const, reason: "x" }]) {
      const repo = await tempDir();
      await putCheckpoint(repo, OWN, checkpointFixture({ level }));
      expect(await findCovering(storeOf(repo), SESSION)).toEqual({ covering: null, problems: [] });
    }
  });

  it("names an unreadable own checkpoint as a problem", async () => {
    const repo = await tempDir();
    const bad = await putCheckpoint(repo, OWN, "{");
    const found = await findCovering(storeOf(repo), SESSION);
    expect(found.covering).toBeNull();
    expect(found.problems).toHaveLength(1);
    expect(found.problems[0].startsWith(`${bad}: `)).toBe(true);
  });

  // C7. Mutation: loop over the directory -> the other file's parse error is a problem line, red.
  it("never reads another session's file, so an unreadable one is not this session's problem", async () => {
    const repo = await tempDir();
    await putCheckpoint(repo, "orca-dev-99999999.json", "{");
    const own = await putCheckpoint(repo, OWN, checkpointFixture());
    expect(await findCovering(storeOf(repo), SESSION)).toEqual({ covering: { path: own, band: 1 }, problems: [] });
  });

  it("no store means no covering and no problem", async () => {
    expect(await findCovering(storeOf(await tempDir()), SESSION)).toEqual({ covering: null, problems: [] });
  });

  it("names a run by the first eight hex digits of the session, and refuses a session that has none", () => {
    expect(runIdFor(SESSION)).toBe("orca-dev-0a1b2c3d");
    expect(runIdFor("session-0a1b2c3d")).toBeNull();
  });
});
