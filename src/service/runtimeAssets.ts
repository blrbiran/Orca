import { cpSync, existsSync, readFileSync, readdirSync, realpathSync, statSync } from "node:fs";
import { join } from "node:path";
import { ServiceRejection } from "./rejection.js";

/**
 * #644 P0.2: the installed data a running backend reads beside its dist. `flows/builtin` is resolved from the module's
 * own location (`src/flow/template/load.ts`), and `skills/orca-control` is the skill the CLI generates and installs.
 * An artifact without them boots with zero built-in templates — a silent behaviour reduction — so packaging refuses.
 */
export const RUNTIME_ASSETS = ["flows/builtin", "skills/orca-control"] as const;

/** Copy locked production packages into their original relative slots, without importing nested extras. */
export function copyProductionClosure(checkout: string, into: string): number {
  const lockPath = join(checkout, "package-lock.json");
  if (!existsSync(lockPath)) throw new ServiceRejection("release-closure-missing", `${lockPath} does not exist; run npm ci first`);
  const lock = JSON.parse(readFileSync(lockPath, "utf8")) as { packages?: Record<string, { dev?: boolean; link?: boolean; optional?: boolean }> };
  let files = 0;
  for (const [key, meta] of Object.entries(lock.packages ?? {})) {
    if (!key.startsWith("node_modules/") || meta.dev === true || meta.link === true) continue;
    if (key.includes("\\") || key.split("/").some(part => part === "" || part === "." || part === "..")) {
      throw new ServiceRejection("release-closure-invalid", `invalid package-lock path ${key}`);
    }
    const source = join(checkout, key);
    if (!existsSync(source)) {
      if (meta.optional === true) continue;
      throw new ServiceRejection("release-closure-missing", `${source} is in the lockfile but not installed; run npm ci first`);
    }
    // Worktrees may link installed packages. Resolve the package root for the copy, but retain its installed slot in
    // the artifact. Nested node_modules are filled by their own lock entries, not by recursively copying extras.
    const root = realpathSync(source);
    const target = join(into, key);
    cpSync(root, target, { recursive: true, filter: (path) => path !== join(root, "node_modules") });
    files += countFiles(target);
  }
  if (files === 0) throw new ServiceRejection("release-closure-missing", `${checkout}: the lockfile names no installed production package`);
  return files;
}

/** Copy each named runtime asset directory, refusing when one is absent. */
export function copyRuntimeAssets(checkout: string, into: string): string[] {
  const copied: string[] = [];
  for (const rel of RUNTIME_ASSETS) {
    const source = join(checkout, rel);
    if (!existsSync(source) || !statSync(source).isDirectory()) throw new ServiceRejection("release-closure-missing", `${source} does not exist; the artifact would boot without it`);
    cpSync(source, join(into, rel), { recursive: true, dereference: true });
    copied.push(rel);
  }
  return copied;
}

function countFiles(dir: string): number {
  let n = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) n += countFiles(full);
    else if (entry.isFile()) n += 1;
  }
  return n;
}