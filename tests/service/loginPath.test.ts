import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { readLoginPath } from "../../src/service/loginPath.js";

// Tester #807, spec 2026-12-24 checks decide P1 and P3. Every shell here is a fake: no criterion runs the person's.
const roots: string[] = [];
afterEach(async () => { while (roots.length) await rm(roots.pop()!, { recursive: true, force: true }); });
async function shell(body: string, name = "zsh"): Promise<{ root: string; path: string }> {
  const root = await mkdtemp(join(tmpdir(), "lp-"));
  roots.push(root);
  const path = join(root, name);
  await writeFile(path, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  return { root, path };
}
const read = (path: string | undefined, boundMs = 10_000) => readLoginPath({ shell: path, home: "/home/ann", user: "ann", boundMs });

describe("readLoginPath", () => {
  it("answers the directories the profile sets, in order, whatever else it prints", async () => {
    const s = await shell(`echo "welcome $PATH"; PATH=/a:/b:rel::/a:/c; export PATH; /bin/sh -c "$4"; echo bye`);
    expect(await read(s.path)).toEqual({ dirs: ["/a", "/b", "/c"] });
  });

  it("asks a login, interactive shell, and hands it only the named variables", async () => {
    const s = await shell(`echo "$1 $2 $3" > "$(dirname "$0")/args"; /usr/bin/env > "$(dirname "$0")/env"; /bin/sh -c "$4"`);
    process.env.ORCA_TEST_SECRET = "sk-secret";
    try { await read(s.path); } finally { delete process.env.ORCA_TEST_SECRET; }
    expect(await readFile(join(s.root, "args"), "utf8")).toBe("-l -i -c\n");
    const names = (await readFile(join(s.root, "env"), "utf8")).split("\n").filter((line) => line.includes("=")).map((line) => line.split("=")[0]!);
    expect(names.filter((name) => !["PWD", "SHLVL", "_", "OLDPWD", "__CF_USER_TEXT_ENCODING"].includes(name)).sort()).toEqual(["HOME", "LOGNAME", "PATH", "SHELL", "TERM", "USER"]);
  });

  it("a shell that hangs is killed with what it started, within the bound", async () => {
    const s = await shell(`sleep 600 & echo $! > "$(dirname "$0")/pid"; wait`);
    expect(await read(s.path, 5_000)).toEqual({ why: `${s.path} did not answer within 5000 ms` });
    const pid = Number(await readFile(join(s.root, "pid"), "utf8"));
    await expect.poll(() => { try { process.kill(pid, 0); return "alive"; } catch { return "gone"; } }).toBe("gone");
  });

  it("does not wait for something the profile left holding the output", async () => {
    const s = await shell(`sleep 3 & /bin/sh -c "$4"`);
    const started = Date.now();
    expect(await read(s.path, 60_000)).toMatchObject({ dirs: expect.any(Array) });
    expect(Date.now() - started).toBeLessThan(2_900);
  });

  it("names why there is no answer", async () => {
    expect(await read(undefined)).toEqual({ why: "SHELL is not set" });
    expect(await read("/bin/tcsh")).toMatchObject({ why: expect.stringContaining("is not one of") });
    expect(await read("/no/such/zsh")).toMatchObject({ why: expect.stringContaining("could not be started") });
    const silent = await shell("exit 0");
    expect(await read(silent.path)).toEqual({ why: `${silent.path} printed no PATH` });
  });
});
