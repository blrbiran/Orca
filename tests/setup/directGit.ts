import { execFileSync } from "node:child_process";
import { accessSync, constants, mkdtempSync, realpathSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

/**
 * #644 R9-8 (master spec §9.14 review finding 7): on macOS `/usr/bin/git` is the xcrun shim, which looks the developer
 * directory up on every call -- 18.4 ms per `git --version` against 4.9 ms for the binary it then runs (2026-12-09,
 * load ~35). Git is the most spawned program in this suite. When the first `git` on PATH is that shim, this file puts a
 * directory holding only a `git` link to `xcrun --find git` (the very binary the shim would run) first on PATH, so the
 * file and every child it spawns call git directly. Nothing else is exposed: Xcode's other tools stay off PATH.
 * Listed after `scopeTmpdir.ts`, so the link lives in the file's own temp root.
 */
function firstOnPath(name: string): string | null {
  for (const dir of (process.env.PATH ?? "").split(delimiter)) {
    if (!dir) continue;
    try { accessSync(join(dir, name), constants.X_OK); return join(dir, name); } catch { /* next */ }
  }
  return null;
}

const onPath = process.platform === "darwin" ? firstOnPath("git") : null;
if (onPath !== null && realpathSync(onPath) === "/usr/bin/git") {
  const real = execFileSync("/usr/bin/xcrun", ["--find", "git"], { encoding: "utf8" }).trim();
  const dir = mkdtempSync(join(tmpdir(), "git-"));
  symlinkSync(real, join(dir, "git"));
  process.env.PATH = `${dir}${delimiter}${process.env.PATH}`;
}
