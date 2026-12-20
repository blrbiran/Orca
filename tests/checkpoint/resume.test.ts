import { existsSync } from "node:fs";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { resume, resumeOutcome } from "../../src/checkpoint/resume.js";
import { writeCheckpoint } from "../../src/checkpoint/write.js";
import { git } from "../../src/scheduler/gitExec.js";
import { isolateChainEnv } from "../helpers/chainEnv.js";
import { checkpointFixture, putCheckpoint } from "../helpers/checkpoint.js";
import { runCli } from "../helpers/runCli.js";
import { NOW, checkpointSession } from "../helpers/session.js";
import { commitFile, tempRepo } from "../helpers/tempRepo.js";
import { SESSION } from "../helpers/transcript.js";

async function written(draft: unknown) {
  const s = await checkpointSession(400_000, draft);
  const result = await writeCheckpoint({ repo: s.repo, sessionRef: SESSION, transcriptPath: s.transcriptPath, draftPath: s.draftPath, now: NOW });
  return { ...s, path: result.path, checkpoint: result.checkpoint };
}

describe("resume (D spec 5 step 4, 9 item 3)", () => {
  isolateChainEnv();

  it("through the real process: judgment, later commits, stale re-run, failed publish check and the human queue", async () => {
    const s = await written({
      next: ["finish task 6"],
      open: ["which window for claude-opus-5"],
      awaitingHuman: [{ kind: "irreversible", what: "push main" }],
      measure: ["true"],
    });
    await commitFile(s.repo, "a.txt", "a\n", "later work");
    const out = await runCli(["dev", "resume", "--repo", s.repo]);
    expect(out.code).toBe(0);
    expect(out.stdout).toContain(`checkpoint: ${s.path}\n`);
    // E6-1: describeLevel has no assertion anywhere else in this plan. Asserted as a literal, not via
    // describeLevel itself (fix round 1: computing the expectation with the function under test means a
    // mutant that makes describeLevel return "" makes the expectation "" too, and toContain("") always
    // passes). checkpointSession(400_000, draft) yields promptTokens=400_000, outputTokens=1 (the
    // transcript helper's fixed output), so level=400_001 against the "[1m]" model's 1,000,000-token
    // window and the default 330,000/450,000 thresholds — band 1.
    expect(out.stdout).toContain("level 400001 of 1000000 (T1 330000, T2 450000, band 1)");
    expect(out.stdout).toContain("\n  1. finish task 6\n");
    expect(out.stdout).toContain("\n  - which window for claude-opus-5\n");
    expect(out.stdout).toContain(" later work\n");
    expect(out.stdout).toContain("measurements (stale (1 file(s) changed since)):\n");
    expect(out.stdout).toContain("  same exit 0 -> 0: true (output ");
    // E6-2: the ls-remote failure sentence (no origin remote in this fixture repo).
    expect(out.stdout).toContain("publish: ls-remote origin failed: ");
    expect(out.stdout).toContain("\n  - [irreversible] push main\n");
  });

  it("fresh right after writing; written on a dirty tree it is stale and says why", async () => {
    const s = await written({ next: ["n"], measure: ["true"] });
    expect((await resume({ repo: s.repo })).text).toContain("measurements (fresh):\n");
    await writeFile(join(s.repo, "stray.txt"), "x");
    await writeCheckpoint({ repo: s.repo, sessionRef: SESSION, transcriptPath: s.transcriptPath, draftPath: s.draftPath, now: NOW });
    expect((await resume({ repo: s.repo })).text).toContain("measurements (stale (written with 1 uncommitted path(s))):\n");
  });

  it("exits 2 naming the measurement whose exit code changed", async () => {
    const s = await written({ next: ["n"], measure: ["test -f flag.txt"] });
    await commitFile(s.repo, "flag.txt", "x\n", "add the flag");
    const result = await resume({ repo: s.repo });
    expect(result.exitCode).toBe(2);
    expect(result.text).toContain("  CHANGED exit 1 -> 0: test -f flag.txt (output ");
  });

  it("reports ahead and behind against origin, measured now", async () => {
    const repo = await tempRepo();
    const bare = await mkdtemp(join(tmpdir(), "orca-origin-"));
    await git(bare, ["init", "-q", "--bare"]);
    await git(repo, ["remote", "add", "origin", bare]);
    await git(repo, ["push", "-q", "origin", "main"]);
    const s = await checkpointSession(400_000, { next: ["n"] });
    // Reuse the session's transcript and draft against the repository that has an origin.
    await writeCheckpoint({ repo, sessionRef: SESSION, transcriptPath: s.transcriptPath, draftPath: s.draftPath, now: NOW });
    await commitFile(repo, "b.txt", "b\n", "after the checkpoint");
    // E6-2: the ls-remote success sentence, against a real local bare repo (never a network remote, GC4).
    expect((await resume({ repo })).text).toContain("; local ahead 1, behind 0 (measured now by ls-remote)\n");
  });

  // C2. Mutation: drop the ancestor test -> the other branch's newer checkpoint is taken, red.
  it("takes the newest checkpoint written on HEAD's line of history, shared across worktrees, never another branch's", async () => {
    const repo = await tempRepo();
    const base = (await git(repo, ["rev-parse", "HEAD"])).trim();
    await putCheckpoint(repo, "orca-dev-11111111.json", checkpointFixture({ runId: "orca-dev-11111111", head: base, writtenAt: "2026-09-17T01:00:00.000Z", next: ["on main"] }));
    await git(repo, ["switch", "-q", "-c", "side"]);
    await commitFile(repo, "side.txt", "s\n", "side work");
    const side = (await git(repo, ["rev-parse", "HEAD"])).trim();
    await putCheckpoint(repo, "orca-dev-22222222.json", checkpointFixture({ runId: "orca-dev-22222222", head: side, writtenAt: "2026-09-17T02:00:00.000Z", next: ["on side"] }));
    expect((await resume({ repo, now: NOW })).text).toContain("\n  1. on side\n");
    await git(repo, ["switch", "-q", "main"]);
    expect((await resume({ repo, now: NOW })).text).toContain("\n  1. on main\n");
    // A linked worktree of the same repository reads the same store.
    const linked = join(await mkdtemp(join(tmpdir(), "orca-linked-")), "wt");
    await git(repo, ["worktree", "add", "-q", linked, "side"]);
    expect((await resume({ repo: linked, now: NOW })).text).toContain("\n  1. on side\n");
  });

  // C3. Mutation: no future skip -> the forged file wins, red.
  it("skips a future-dated and names an unreadable file, and breaks a writtenAt tie by file name", async () => {
    const repo = await tempRepo();
    const head = (await git(repo, ["rev-parse", "HEAD"])).trim();
    await putCheckpoint(repo, "orca-dev-aaaaaaaa.json", checkpointFixture({ runId: "orca-dev-aaaaaaaa", head, writtenAt: "2026-09-17T01:00:00.000Z", next: ["a"] }));
    await putCheckpoint(repo, "orca-dev-bbbbbbbb.json", checkpointFixture({ runId: "orca-dev-bbbbbbbb", head, writtenAt: "2026-09-17T01:00:00.000Z", next: ["b"] }));
    await putCheckpoint(repo, "orca-dev-cccccccc.json", checkpointFixture({ runId: "orca-dev-cccccccc", head, writtenAt: "2099-01-01T00:00:00.000Z", next: ["forged"] }));
    const bad = await putCheckpoint(repo, "orca-dev-dddddddd.json", "{");
    const text = (await resume({ repo, now: NOW })).text;
    expect(text).toContain("\n  1. b\n");
    expect(text).toContain(`skipped: ${bad}: not JSON`);
    expect(text).toContain("in the future");
    expect(text).not.toContain("forged");
  });

  it("with --checkpoint reads the named file, not the newest", async () => {
    const repo = await tempRepo();
    const headSha = (await git(repo, ["rev-parse", "HEAD"])).trim();
    const first = await putCheckpoint(repo, "orca-dev-0a1b2c3d.json", checkpointFixture({ head: headSha, next: ["the named one"], writtenAt: "2026-09-17T00:00:00.000Z" }));
    await putCheckpoint(repo, "orca-dev-ffffffff.json", checkpointFixture({ head: headSha, runId: "orca-dev-ffffffff", writtenAt: "2026-09-17T02:00:00.000Z" }));
    const text = (await resume({ repo, checkpointPath: first })).text;
    expect(text).toContain(`checkpoint: ${first}\n`);
    expect(text).toContain("\n  1. the named one\n");

    // E6-2: checkpoint-invalid, via --checkpoint pointing at a file that is not JSON at all.
    const badCheckpoint = join(repo, "not-a-checkpoint.txt");
    await writeFile(badCheckpoint, "not json");
    await expect(resume({ repo, checkpointPath: badCheckpoint })).rejects.toMatchObject({ code: "checkpoint-invalid" });

    // Fix round 1 (minor): checkpoint-invalid also fires for valid JSON of the wrong shape.
    const wrongShape = join(repo, "wrong-shape.json");
    await writeFile(wrongShape, JSON.stringify({}));
    await expect(resume({ repo, checkpointPath: wrongShape })).rejects.toMatchObject({ code: "checkpoint-invalid" });
  });

  it("refuses by name when no checkpoint is reachable from HEAD", async () => {
    await expect(resume({ repo: await tempRepo() })).rejects.toMatchObject({ code: "no-checkpoint" });
  });

  it("refuses a recorded measurement the Tier 0 gate blocks, without running it (Tier 0 gate spec 6.4)", async () => {
    const repo = await tempRepo();
    const outside = await mkdtemp(join(tmpdir(), "orca-gated-"));
    const sha = (await git(repo, ["rev-parse", "HEAD"])).trim();
    await putCheckpoint(
      repo,
      "orca-dev-0a1b2c3d.json",
      checkpointFixture({
        head: sha,
        measurements: [{ command: `git push origin main; touch ${outside}/ran`, exitCode: 0, commit: sha, observedAt: "2026-09-17T00:00:00.000Z", outputPath: "/nonexistent/1.txt" }],
      }),
    );
    await expect(resume({ repo })).rejects.toMatchObject({ code: "measurement-gated" });
    expect(existsSync(join(outside, "ran"))).toBe(false);
  });

  it("through the real process a refusal is one stderr line and exit 1 (unchanged by D-launch)", async () => {
    const repo = await tempRepo();
    const out = await runCli(["dev", "resume", "--repo", repo]);
    expect([out.code, out.stdout]).toEqual([1, ""]);
    expect(out.stderr).toMatch(/^rejected: no-checkpoint: no checkpoint in .*\/\.git\/orca\/checkpoints was written on HEAD's line of history\n$/);
  });

  it("a chain record commit does not make the measurements stale (D-launch spec §4.4, review M4)", async () => {
    const s = await written({ next: ["n"], measure: ["true"] });
    await mkdir(join(s.repo, ".orca", "chains"), { recursive: true });
    await commitFile(s.repo, ".orca/chains/chain-0000000a.json", "{}\n", "chore(chain): chain-0000000a, started");
    expect((await resume({ repo: s.repo })).text).toContain("measurements (fresh):\n");
  });

  it("resumeOutcome turns a named refusal into a value and passes success through (D-launch spec §2, review 1)", async () => {
    const repo = await tempRepo();
    const refused = await resumeOutcome({ repo });
    expect([refused.exitCode, refused.text, refused.rejection?.code]).toEqual([1, "", "no-checkpoint"]);
    const s = await written({ next: ["n"] });
    const ok = await resumeOutcome({ repo: s.repo });
    expect([ok.exitCode, ok.rejection]).toEqual([0, null]);
    expect(ok.text).toContain("\nnext:\n  1. n\n");
  });
});
