import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileTmpRoot } from "../../setup/scopeTmpdir.js";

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
  // The setup hook owns the template tree, even if a case points TMPDIR elsewhere.
  if (template === undefined || !statSync(join(template, ".git", "objects"), { throwIfNoEntry: false })?.isDirectory()) {
    template = join(mkdtempSync(join(fileTmpRoot, "orca-repo-template-")), "repo");
    mkdirSync(template);
    fixtureGit(template, "init", "-q", "-b", "main");
    for (const [path, content] of Object.entries(files)) { mkdirSync(dirname(join(template, path)), { recursive: true }); writeFileSync(join(template, path), content); }
    fixtureGit(template, "add", "-A");
    fixtureGit(template, "commit", "-qm", "base");
    templates.set(key, template);
  }
  cpSync(template, repo, { recursive: true });
}
