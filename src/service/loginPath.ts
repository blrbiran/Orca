import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { basename, isAbsolute } from "node:path";

/**
 * Tester #807 (spec 2026-12-24 checks decide, P1): the PATH the person's own terminal has, read by running their login
 * shell once. A service manager starts the panel with a bare PATH, and no fixed list can know where a person's tools are.
 * Only PATH is asked for: what else the shell exports (an API key, say) never leaves it.
 */
export type LoginPath = { dirs: string[] } | { why: string };

/** The shells that take `-l -i -c` and print "$PATH" colon-joined. */
const SHELLS = new Set(["sh", "bash", "zsh", "dash", "ksh", "fish"]);
const BASE_PATH = "/usr/bin:/bin:/usr/sbin:/sbin";
export const LOGIN_SHELL_BOUND_MS = 10_000;
const OUTPUT_BOUND = 1024 * 1024;

export function readLoginPath(input: { shell: string | undefined; home: string; user: string; boundMs?: number }): Promise<LoginPath> {
  const { shell } = input;
  if (shell === undefined || shell === "") return Promise.resolve({ why: "SHELL is not set" });
  if (!isAbsolute(shell) || !SHELLS.has(basename(shell))) return Promise.resolve({ why: `SHELL=${shell} is not one of ${[...SHELLS].join(", ")}` });
  const boundMs = input.boundMs ?? LOGIN_SHELL_BOUND_MS;
  // A profile may print anything; only what stands between two markers it cannot know is the answer.
  const mark = `orca-path-${randomUUID()}`;
  const answerIn = (text: string): string | undefined => text.split(mark)[2] === undefined ? undefined : text.split(mark)[1];
  return new Promise((resolve) => {
    // Its own session (`detached`): an interactive shell must not take the person's terminal, and its group can be killed.
    const child = spawn(shell, ["-l", "-i", "-c", `printf '${mark}%s${mark}' "$PATH"`], {
      detached: true, stdio: ["ignore", "pipe", "ignore"], cwd: "/",
      env: { HOME: input.home, USER: input.user, LOGNAME: input.user, SHELL: shell, TERM: "dumb", PATH: BASE_PATH },
    });
    let output = "", exited = false, settled = false;
    const settle = (why: string): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.stdout.destroy();
      const answer = answerIn(output);
      const dirs = [...new Set((answer ?? "").split(":").filter((dir) => isAbsolute(dir)))];
      resolve(dirs.length > 0 ? { dirs } : { why });
    };
    const timer = setTimeout(() => {
      try { process.kill(-child.pid!, "SIGKILL"); } catch { /* it is gone */ }
      settle(`${shell} did not answer within ${boundMs} ms`);
    }, boundMs);
    child.stdout.on("data", (chunk: Buffer) => {
      if (output.length < OUTPUT_BOUND) output += chunk.toString("utf8");
      if (exited && answerIn(output) !== undefined) settle("");
    });
    child.once("error", (error) => settle(`${shell} could not be started: ${error.message}`));
    // `exit`, not only `close`: something the profile left running may hold the pipe open after the answer is there.
    child.once("exit", () => { exited = true; if (answerIn(output) !== undefined) settle(""); });
    child.once("close", () => settle(`${shell} printed no PATH`));
  });
}
