import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { exitCheckpoint } from "../../src/checkpoint/covering.js";
import { ORCA_IDENTITY, git } from "../../src/scheduler/gitExec.js";
import { checkpointFixture, putCheckpoint, storeOf } from "../helpers/checkpoint.js";
import { tempRepo } from "../helpers/tempRepo.js";
import { SESSION } from "../helpers/transcript.js";

const NAME = "orca-dev-0a1b2c3d.json";
const headOf = async (repo: string) => (await git(repo, ["rev-parse", "HEAD"])).trim();
const commitEmpty = (repo: string, m: string) => git(repo, [...ORCA_IDENTITY, "commit", "-q", "--allow-empty", "-m", m]);

describe("exitCheckpoint (D-launch spec §3.2, §3.5; spec 2026-12-20 D5)", () => {
  it("X1 finds this session's checkpoint with a chain mark written at HEAD or an ancestor of it", async () => {
    const repo = await tempRepo();
    await putCheckpoint(repo, NAME, checkpointFixture({ head: await headOf(repo), chain: { status: "continue", why: "more" } }));
    await commitEmpty(repo, "later work");
    const found = await exitCheckpoint(repo, storeOf(repo), SESSION);
    expect(found.kind === "found" && [found.path, found.fileName, found.checkpoint.chain]).toEqual([join(storeOf(repo), NAME), NAME, { status: "continue", why: "more" }]);
  });

  // C9. Mutation: drop the ancestor test -> found, red.
  it("X2 a checkpoint written on a commit HEAD does not contain is not this line's", async () => {
    const repo = await tempRepo();
    await commitEmpty(repo, "a");
    const elsewhere = await headOf(repo);
    await git(repo, ["reset", "-q", "--soft", "HEAD~1"]);
    await putCheckpoint(repo, NAME, checkpointFixture({ head: elsewhere, chain: { status: "done", why: "w" } }));
    const found = await exitCheckpoint(repo, storeOf(repo), SESSION);
    expect(found).toEqual({ kind: "absent", reason: `${join(storeOf(repo), NAME)} was written at ${elsewhere.slice(0, 7)}, which HEAD does not contain` });
  });

  it("X3 a mid-session checkpoint (no chain) is not an exit checkpoint (review I9)", async () => {
    const repo = await tempRepo();
    await putCheckpoint(repo, NAME, checkpointFixture({ head: await headOf(repo) }));
    expect(await exitCheckpoint(repo, storeOf(repo), SESSION)).toEqual({ kind: "absent", reason: `${join(storeOf(repo), NAME)} has no chain field` });
  });

  it("X4 a file under this run id that names another session is not this session's", async () => {
    const repo = await tempRepo();
    const other = "0a1b2c3d-ffff-4000-8000-000000000000";
    await putCheckpoint(repo, NAME, checkpointFixture({ head: await headOf(repo), sessionRef: other, chain: { status: "done", why: "w" } }));
    expect(await exitCheckpoint(repo, storeOf(repo), SESSION)).toEqual({ kind: "absent", reason: `${join(storeOf(repo), NAME)} belongs to session ${other}` });
  });

  it("X5 a file that is not JSON is absent with the reason; no file is absent", async () => {
    const repo = await tempRepo();
    expect(await exitCheckpoint(repo, storeOf(repo), SESSION)).toEqual({ kind: "absent", reason: `no ${join(storeOf(repo), NAME)}` });
    await putCheckpoint(repo, NAME, "{");
    const found = await exitCheckpoint(repo, storeOf(repo), SESSION);
    expect(found.kind === "absent" && found.reason.startsWith(`${join(storeOf(repo), NAME)} is not a checkpoint: not JSON`)).toBe(true);
  });

  // C4: a v1 file copied from the old committed location still is an exit checkpoint.
  it("X6 a migrated v1 checkpoint with a chain mark is accepted", async () => {
    const repo = await tempRepo();
    const { worktreeChanges: _drop, ...v2 } = checkpointFixture({ head: await headOf(repo), chain: { status: "done", why: "w" } });
    await putCheckpoint(repo, NAME, { ...v2, v: 1 });
    const found = await exitCheckpoint(repo, storeOf(repo), SESSION);
    expect(found.kind === "found" && found.checkpoint.worktreeChanges).toBe(0);
  });
});
