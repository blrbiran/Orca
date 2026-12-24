import { mkdtemp, readFile, rm } from "node:fs/promises";
import { chmod, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runAsCheck, runCheckRecorded } from "../../src/control/checkCommand.js";

// Human ruling 2026-11-05 (session e2ad4802): every command Orca runs itself as a check -- the criteria base run, the
// reproduce-first check and the integration check, setup and checks alike -- goes through one runner, so a failure reads
// the same everywhere: the exit (or the bound that killed it), the output's tail, and one preparation (setupCommands.test.ts).
const dirs: string[] = [];
afterEach(async () => { for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true }); });
const workdir = async (): Promise<string> => { const dir = await mkdtemp(join(tmpdir(), "orca-check-command-")); dirs.push(dir); return dir; };

describe("runAsCheck", () => {
  it("an exit 0 is no failure; a non-zero exit is answered with its code and the output's last 2048 characters", async () => {
    const dir = await workdir();
    expect(await runAsCheck(dir, "true", 10_000, { runId: "run-c" })).toBeNull();
    const failure = await runAsCheck(dir, "printf 'x%.0s' $(seq 1 3000); printf 'END' >&2; exit 7", 10_000, { runId: "run-c" });
    expect(failure).toMatchObject({ command: expect.stringContaining("exit 7"), exit: "7" });
    expect(failure!.tail).toHaveLength(2048);
    expect(failure!.tail.endsWith("END")).toBe(true);
  });

  it("a command past its bound is a failure named by the bound, with no tail", async () => {
    const dir = await workdir();
    expect(await runAsCheck(dir, "sleep 5", 200, { runId: "run-c" })).toEqual({ command: "sleep 5", exit: "timeout 200 ms", tail: "" });
  });

  it("names the failing tests a node:test tail gives, only for a non-zero exit (#391)", async () => {
    const dir = await workdir();
    const failed = await runAsCheck(dir, "printf 'not ok 1 - login rejects\\nnot ok 2 - signup works\\n# fail 2\\n'; exit 1", 10_000, { runId: "run-c" });
    // mutation: drop the parseFailureSummary call -> failures absent, red
    expect(failed).toMatchObject({ failures: ["login rejects", "signup works"] });
    // A reading of a green command's output is not a failure list.
    expect((await runCheckRecorded(dir, "printf 'not ok 1 - reported but exit 0\\n'", 10_000, { runId: "run-c" })).failures).toBeUndefined();
  });

  it("keeps a failure name even when it precedes the display tail (#527)", async () => {
    const dir = await workdir();
    const failed = await runAsCheck(dir, "printf 'not ok 1 - login rejects\n'; printf 'x%.0s' $(seq 1 3000); printf '\n# fail 1\n'; exit 1", 10_000, { runId: "run-c" });
    expect(failed?.tail).toHaveLength(2048);
    expect(failed?.tail).not.toContain("login rejects");
    expect(failed?.failures).toEqual(["login rejects"]);
  });

  it("runs as the dispatched run", async () => {
    const dir = await workdir();
    expect(await runAsCheck(dir, 'printf "%s" "$ORCA_DISPATCHED_RUN" > who.txt', 10_000, { runId: "run-who" })).toBeNull();
    expect(await readFile(join(dir, "who.txt"), "utf8")).toBe("run-who");
  });
});

// Tester #807, spec 2026-12-24 checks decide P4: a login shell reads /etc/profile, whose path_helper on macOS puts /usr/bin
// before the directories the panel's PATH names first.
describe("the shell a check runs in", () => {
  it("keeps the inherited PATH order", async () => {
    const dir = await workdir(), bin = join(dir, "bin"), before = process.env.PATH;
    await mkdir(bin);
    await writeFile(join(bin, "ls"), "#!/bin/sh\necho mine\n"); await chmod(join(bin, "ls"), 0o755);
    process.env.PATH = `${bin}:/usr/bin:/bin`;
    try {
      // mutation: `sh -lc` again -> the system's ls, red (macOS).
      expect((await runCheckRecorded(dir, "ls", 10_000, { runId: "run-c" })).tail).toBe("mine");
    } finally { process.env.PATH = before; }
  });
});
