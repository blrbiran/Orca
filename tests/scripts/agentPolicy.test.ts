import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";

const script = resolve("scripts/check-claude-md-lines.mjs");
const hook = resolve("scripts/githooks/pre-commit");
const loader = "@AGENTS.md\n";
const policy = "# Orca development policy\n\nUse the scoped test gate.\n";

function fixture() {
  // The suite's scoped temp root owns cleanup. No hook is installed in the fixture.
  const cwd = mkdtempSync(join(tmpdir(), "agent-policy-"));
  mkdirSync(join(cwd, "scripts"));
  writeFileSync(join(cwd, "scripts/check-claude-md-lines.mjs"), readFileSync(script));
  writeFileSync(join(cwd, "scripts/check-guards.mjs"), "// This fixture has no guard routes; exercise the real policy hook.\n");
  const write = (file: string, text: string) => writeFileSync(join(cwd, file), text);
  const git = (...args: string[]) => {
    const r = spawnSync("git", args, { cwd, encoding: "utf8" });
    if (r.status !== 0) throw new Error(r.stderr);
  };
  const check = (staged = false) => {
    const r = staged ? spawnSync("/bin/sh", [hook], { cwd, encoding: "utf8" })
      : spawnSync(process.execPath, [script], { cwd, encoding: "utf8" });
    return { code: r.status, out: r.stdout + r.stderr };
  };
  git("init", "-q", "-b", "main");
  return { cwd, write, git, check };
}

it("checks the canonical policy instead of spending the budget on the Claude loader", () => {
  const f = fixture();
  f.write("CLAUDE.md", loader);
  f.write("AGENTS.md", "line\n".repeat(201));
  const r = f.check();
  expect(r.code, r.out).toBe(1);
  expect(r.out).toContain("AGENTS.md: 201 lines");
});

it.each(["missing", "blank", "symlink"])("refuses a %s canonical policy", (shape) => {
  const f = fixture();
  f.write("CLAUDE.md", loader);
  if (shape === "blank") f.write("AGENTS.md", "\n  \n");
  if (shape === "symlink") {
    f.write("valid.md", policy);
    symlinkSync("valid.md", join(f.cwd, "AGENTS.md"));
  }
  const r = f.check();
  expect(r.code, r.out).toBe(1);
  expect(r.out).toContain("AGENTS.md");
});

it.each([false, true])("rejects the broken %s stage even with correct working files", (wrongLoader) => {
  const f = fixture();
  f.write("CLAUDE.md", wrongLoader ? "@other.md\n" : loader);
  f.git("add", "CLAUDE.md");
  if (wrongLoader) {
    f.write("AGENTS.md", policy);
    f.git("add", "AGENTS.md");
  }
  f.write("CLAUDE.md", loader);
  f.write("AGENTS.md", policy);
  const r = f.check(true);
  expect(r.code, r.out).toBe(1);
  expect(r.out).toContain(wrongLoader ? "CLAUDE.md" : "AGENTS.md");
  f.git("add", "CLAUDE.md", "AGENTS.md");
  const good = f.check(true);
  expect(good.code, good.out).toBe(0);
  expect(good.out).toContain("AGENTS.md is");
});

it("rejects a second copy of instructions in the loader", () => {
  const f = fixture();
  f.write("AGENTS.md", policy);
  f.write("CLAUDE.md", loader + "\nA separate policy.\n");
  const r = f.check();
  expect(r.code, r.out).toBe(1);
  expect(r.out).toContain("CLAUDE.md");
});
