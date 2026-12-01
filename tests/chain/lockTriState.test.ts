// #592 criterion 2 and 4 (spec §4.2, §6): a chain that cannot read its own start time must refuse by name and say why,
// and a holder it cannot check must read as "held but unverified", never as "stale" — stealing a lock it could not verify
// is how two chains end up in one worktree.
import { describe, expect, it } from "vitest";
import { acquireChainLock, lockState } from "../../src/chain/lock.js";
import { readProcessStartTime } from "../../src/service/processInfo.js";
import { tempRepo } from "../helpers/tempRepo.js";

const unavailable = async () => ({ kind: "unavailable" as const, errno: "EPERM" as const, detail: "ps: Operation not permitted" });

describe("chain lock under an unreadable ps (#592)", () => {
  it("acquire refuses by name, with the errno in the message", async () => {
    const repo = await tempRepo();
    const promise = acquireChainLock(repo, "chain-0000000a", { startTimeOf: unavailable });
    await expect(promise).rejects.toMatchObject({ code: "chain-start-time-unreadable" });
    await expect(promise).rejects.toThrow(/EPERM/);
  });

  it("a holder whose start time cannot be read is held-but-unverified, not stale", async () => {
    const repo = await tempRepo();
    // A lock written by an ordinary (readable) acquire, then read back under an unreadable ps.
    const lock = await acquireChainLock(repo, "chain-0000000a");
    const state = await lockState(repo, { startTimeOf: unavailable });
    expect(state.kind).toBe("unverified");
    await lock.release();
  });

  it("an absent reading keeps the old meaning: the holder is gone, stale", async () => {
    const repo = await tempRepo();
    const lock = await acquireChainLock(repo, "chain-0000000a");
    const state = await lockState(repo, { startTimeOf: async () => ({ kind: "absent" as const }) });
    expect(state.kind).toBe("stale");
    await lock.release();
  });

  it("by default the real tri-state reader is used, so nothing changes where ps works", async () => {
    const repo = await tempRepo();
    const lock = await acquireChainLock(repo, "chain-0000000a");
    expect((await lockState(repo)).kind).toBe("held");
    expect((await readProcessStartTime(process.pid)).kind).toBe("known");
    await lock.release();
  });
});