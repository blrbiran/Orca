import { existsSync, statSync } from "node:fs";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { describeLevel } from "../../src/checkpoint/schema.js";
import { writeCheckpoint } from "../../src/checkpoint/write.js";
import { git } from "../../src/scheduler/gitExec.js";
import { isolateChainEnv } from "../helpers/chainEnv.js";
import { runCli } from "../helpers/runCli.js";
import { NOW, checkpointSession, writeTranscript } from "../helpers/session.js";
import { SESSION } from "../helpers/transcript.js";

// Spec 2026-12-20 D1: the store in the common git directory, never the worktree.
const FILE = ".git/orca/checkpoints/orca-dev-0a1b2c3d.json";
const head = async (repo: string): Promise<string> => (await git(repo, ["rev-parse", "HEAD"])).trim();
const write = (s: { repo: string; transcriptPath: string; draftPath: string }) =>
  writeCheckpoint({ repo: s.repo, sessionRef: SESSION, transcriptPath: s.transcriptPath, draftPath: s.draftPath, now: NOW });

describe("writeCheckpoint (D spec 5 step 2, 9 item 1)", () => {
  isolateChainEnv();

  // Spec 2026-12-20, correction of 2026-12-23. Mutation: drop windowAssumedFrom from write.ts's record or from describeLevel -> red.
  it("records and prints which model an assumed window came from", async () => {
    const s = await checkpointSession(400_000, { next: ["go on"] });
    const dev = await mkdtemp(join(tmpdir(), "orca-level-"));
    await writeFile(join(dev, "level.json"), JSON.stringify({ windows: { "claude-opus-5-5": 1_000_000 } }));
    const transcript = await readFile(s.transcriptPath, "utf8");
    await writeFile(s.transcriptPath, transcript.replaceAll("claude-opus-5[1m]", "claude-opus-5-6"));
    const before = process.env.ORCA_DEV_DIR;
    process.env.ORCA_DEV_DIR = dev;
    try {
      await write(s);
    } finally {
      if (before === undefined) delete process.env.ORCA_DEV_DIR;
      else process.env.ORCA_DEV_DIR = before;
    }
    const { level } = JSON.parse(await readFile(join(s.repo, FILE), "utf8"));
    expect(level).toMatchObject({ windowTokens: 1_000_000, windowAssumedFrom: "claude-opus-5-5" });
    expect(describeLevel(level)).toContain("of 1000000 assumed from claude-opus-5-5 (T1");
  });

  // C1. Mutation: commit the file again -> HEAD moves and the porcelain listing changes, red.
  it("writes what the code measured into the store, 0600 in a 0700 directory, and commits nothing", async () => {
    const s = await checkpointSession(400_000, { next: ["finish task 6"], measure: ["true", "exit 3"] });
    const before = await head(s.repo);
    const result = await write(s);
    const stored = JSON.parse(await readFile(join(s.repo, FILE), "utf8"));
    expect(result.path).toBe(join(s.repo, FILE));
    expect(stored.v).toBe(2);
    expect(stored.head).toBe(before);
    expect(stored.worktreeChanges).toBe(0);
    expect(stored.level).toEqual({ kind: "reading", level: 400_001, windowTokens: 1_000_000, t1: 330_000, t2: 450_000, band: 1 });
    expect(stored.measurements.map((m: { command: string; exitCode: number; commit: string }) => [m.command, m.exitCode, m.commit])).toEqual([
      ["true", 0, before],
      ["exit 3", 3, before],
    ]);
    expect(stored.next).toEqual(["finish task 6"]);
    expect(await head(s.repo)).toBe(before);
    expect(await git(s.repo, ["status", "--porcelain", "--untracked-files=all"])).toBe("");
    expect(statSync(join(s.repo, FILE)).mode & 0o777).toBe(0o600);
    expect(statSync(join(s.repo, ".git", "orca", "checkpoints")).mode & 0o777).toBe(0o700);
  });

  it("C1: a dirty worktree is written and counted, not refused", async () => {
    const s = await checkpointSession(400_000, { next: ["n"] });
    await writeFile(join(s.repo, "stray.txt"), "x");
    await writeFile(join(s.repo, "other.txt"), "y");
    const before = await head(s.repo);
    await write(s);
    const stored = JSON.parse(await readFile(join(s.repo, FILE), "utf8"));
    expect(stored.worktreeChanges).toBe(2);
    expect(await head(s.repo)).toBe(before);
  });

  it("keeps each measurement's whole output where the checkpoint says", async () => {
    const s = await checkpointSession(1, { next: ["n"], measure: ["echo measured-output; echo to-stderr 1>&2"] });
    await write(s);
    const stored = JSON.parse(await readFile(join(s.repo, FILE), "utf8"));
    expect(await readFile(stored.measurements[0].outputPath, "utf8")).toBe("measured-output\nto-stderr\n");
  });

  // C5. Mutation: compare the porcelain listing instead of the content digest -> the second case passes, red.
  it("refuses a measurement that edits an already-modified file, by content", async () => {
    const s = await checkpointSession(400_000, { next: ["n"], measure: ["echo more >> modified.txt"] });
    await writeFile(join(s.repo, "modified.txt"), "first\n");
    await expect(write(s)).rejects.toMatchObject({ code: "measurement-dirtied-worktree" });
    expect(existsSync(join(s.repo, FILE))).toBe(false);
  });

  it("refuses a measurement that dirties the worktree and writes nothing", async () => {
    const s = await checkpointSession(400_000, { next: ["n"], measure: ["touch made-by-measurement.txt"] });
    const before = await head(s.repo);
    await expect(write(s)).rejects.toMatchObject({ code: "measurement-dirtied-worktree" });
    expect(existsSync(join(s.repo, FILE))).toBe(false);
    expect(await head(s.repo)).toBe(before);

    // E5-3: head-moved — a measurement that commits leaves the worktree clean (so
    // measurement-dirtied-worktree does not fire) but moves HEAD out from under the reading just taken.
    const moved = await checkpointSession(400_000, {
      next: ["n"],
      measure: ["git -c user.name=x -c user.email=y commit -q --allow-empty -m x"],
    });
    const beforeMoved = await head(moved.repo);
    await expect(write(moved)).rejects.toMatchObject({ code: "head-moved" });
    expect(existsSync(join(moved.repo, FILE))).toBe(false);
    expect(await head(moved.repo)).not.toBe(beforeMoved);
  });

  it("refuses a draft with nothing to do next, by name", async () => {
    const s = await checkpointSession(400_000, { next: [] });
    await expect(write(s)).rejects.toMatchObject({ code: "draft-invalid" });

    // E5-3: session-ref-unusable — checked before the draft even, so it fires here regardless of the
    // (also invalid) draft above; "session-x" has no eight-hex-digit prefix to name a run.
    await expect(
      writeCheckpoint({ repo: s.repo, sessionRef: "session-x", transcriptPath: s.transcriptPath, draftPath: s.draftPath, now: NOW }),
    ).rejects.toMatchObject({ code: "session-ref-unusable" });
  });

  it("still writes when there is no reading, and says why", async () => {
    const s = await checkpointSession(1, { next: ["n"] });
    await writeCheckpoint({ repo: s.repo, sessionRef: SESSION, transcriptPath: "/nonexistent/t.jsonl", draftPath: s.draftPath, now: NOW });
    const stored = JSON.parse(await readFile(join(s.repo, FILE), "utf8"));
    expect(stored.level.kind).toBe("no-reading");
    expect(stored.level.reason).toContain("/nonexistent/t.jsonl");
  });

  it("a later write in the same session replaces the file, at the new band", async () => {
    const s = await checkpointSession(400_000, { next: ["n"] });
    await write(s);
    await writeTranscript(s.transcriptPath, 460_000);
    await write(s);
    const stored = JSON.parse(await readFile(join(s.repo, FILE), "utf8"));
    expect(stored.level.band).toBe(2);
    expect((await git(s.repo, ["log", "--format=%H"])).trim().split("\n")).toHaveLength(1);
  });

  it("through the real process: prints where it wrote and exits 0; a rejection exits 1 by name", async () => {
    const s = await checkpointSession(400_000, { next: ["n"] });
    const args = ["dev", "checkpoint", "write", "--repo", s.repo, "--session", SESSION, "--transcript", s.transcriptPath, "--draft", s.draftPath];
    const ok = await runCli(args);
    expect(ok.code).toBe(0);
    expect(ok.stdout.startsWith(`wrote ${join(s.repo, FILE)}\n`)).toBe(true);
    expect(ok.stdout).not.toContain("committed");
    // #709 criterion 4: the help (and the docs generated from the same registry entry) says what the command does.
    // Mutation: restore "write and commit" / "written and committed" in the registry entry -> red.
    const help = await runCli(["dev", "checkpoint", "write", "--help"]);
    expect(help.code).toBe(0);
    expect(help.stdout).toContain("never committed");
    expect(help.stdout).not.toMatch(/write and commit|written and committed/);
    const refused = await runCli([...args.slice(0, 6), "session-x", ...args.slice(7)]);
    expect(refused.code).toBe(1);
    expect(refused.stderr.startsWith("rejected: session-ref-unusable: ")).toBe(true);
  });

  it("refuses a measurement the Tier 0 gate blocks without running it, after running the ones before it (Tier 0 gate spec 6.4)", async () => {
    const outside = await mkdtemp(join(tmpdir(), "orca-gated-"));
    const s = await checkpointSession(400_000, { next: ["n"], measure: [`touch ${outside}/first`, `git push origin main; touch ${outside}/ran`] });
    const before = await head(s.repo);
    await expect(write(s)).rejects.toMatchObject({ code: "measurement-gated" });
    expect(existsSync(join(outside, "first"))).toBe(true);
    expect(existsSync(join(outside, "ran"))).toBe(false);
    expect(existsSync(join(s.repo, FILE))).toBe(false);
    expect(await head(s.repo)).toBe(before);
  });
});
