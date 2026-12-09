import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

// #644 R9-3 (master spec §9.14): spawning git was a fifth of the sampled test CPU, and every harness built the same
// one-commit repository with three git processes. The first call per file set in a test file builds it once; every
// call copies that template (working tree and .git), so all harnesses of one file start from the same base commit.
const templates = new Map<string, string>();

export const fixtureGit = (cwd: string, ...args: string[]): string =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "core.hooksPath=/dev/null", ...args], { cwd, encoding: "utf8" }).trim();

/** Make `repo` a git repository on `main` whose one commit "base" holds exactly `files`. */
export function seedBaseRepo(repo: string, files: Readonly<Record<string, string>>): void {
  const key = JSON.stringify(Object.entries(files).sort(([a], [b]) => a.localeCompare(b)));
  let template = templates.get(key);
  // A criterion may point TMPDIR at a directory of its own and remove it between cases, taking the template with it.
  if (template === undefined || !existsSync(join(template, ".git"))) {
    template = join(mkdtempSync(join(tmpdir(), "orca-repo-template-")), "repo");
    mkdirSync(template);
    fixtureGit(template, "init", "-q", "-b", "main");
    for (const [path, content] of Object.entries(files)) { mkdirSync(dirname(join(template, path)), { recursive: true }); writeFileSync(join(template, path), content); }
    fixtureGit(template, "add", "-A");
    fixtureGit(template, "commit", "-qm", "base");
    templates.set(key, template);
  }
  cpSync(template, repo, { recursive: true });
}
