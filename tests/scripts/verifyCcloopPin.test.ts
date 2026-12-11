import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";

const PIN = "a".repeat(40);
const OLD = "b".repeat(40);

function verify(commit: string | undefined, { alias = false, preserveMain = false, spec = `github:blrbiran/ccloop#${PIN}` } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "op-")));
  try {
    const write = (file: string, value: string, mode = 0o600) => {
      const path = join(root, file);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, value, { mode });
    };
    write("package.json", JSON.stringify({ dependencies: { ccloop: spec } }));
    write("package-lock.json", JSON.stringify({ packages: { "node_modules/ccloop": { resolved: `git+https://example.invalid/ccloop.git#${PIN}` } } }));
    if (commit !== undefined) write("node_modules/ccloop/dist/build-info.json", JSON.stringify({ commit }));
    write("node_modules/.bin/vitest", `#!${process.execPath}\n` +
      `const fs = require("node:fs");\n` +
      `fs.writeFileSync("e2e-started", "yes");\n` +
      `fs.writeFileSync(process.argv.find(a => a.startsWith("--outputFile.json=")).slice(18), JSON.stringify({numTotalTests:3,numPassedTests:3,numFailedTests:0,numPendingTests:0,numTodoTests:0}));\n`, 0o700);
    const script = join(root, "scripts", "verify-ccloop-pin.mjs");
    mkdirSync(dirname(script));
    copyFileSync(new URL("../../scripts/verify-ccloop-pin.mjs", import.meta.url), script);
    const link = join(root, "gate.mjs");
    if (alias) symlinkSync(script, link);
    const args = [...(preserveMain ? ["--preserve-symlinks-main"] : []), alias ? link : script];
    const run = spawnSync(process.execPath, args, { cwd: root, env: { ...process.env, TMPDIR: root }, encoding: "utf8" });
    return { status: run.status, stdout: run.stdout, stderr: run.stderr, e2eStarted: existsSync(join(root, "e2e-started")) };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

describe("verify-ccloop-pin builds match the declared pin (#675)", () => {
  it.each([OLD, undefined])("refuses a stale or unverifiable installed build: %s", (bad) => {
    const result = verify(bad);
    expect(result).toMatchObject({ status: 1, e2eStarted: false });
    expect(result.stderr).toContain("npm ci");
    if (bad === OLD) expect(result.stderr).toContain(OLD);
  });

  it.each([false, true])("checks the pin through an alias with preserve-symlinks-main=%s", (preserveMain) => {
    const result = verify(OLD, { alias: true, preserveMain });
    expect(result).toMatchObject({ status: 1, e2eStarted: false });
    expect(result.stderr).toContain(OLD);
  });

  it("refuses a file dependency whose path happens to end in a commit-shaped fragment", () => {
    const result = verify(PIN, { spec: `file:../elsewhere#${PIN}` });
    expect(result).toMatchObject({ status: 1, e2eStarted: false });
    expect(result.stderr).toContain("does not declare a full ccloop commit pin");
  });

  it("still runs the default-resolution E2E when the build matches", () => {
    const result = verify(PIN);
    expect(result).toMatchObject({ status: 0, e2eStarted: true });
    expect(result.stdout).toContain('"passed":3');
  });
});
