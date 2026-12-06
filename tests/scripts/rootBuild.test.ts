import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

it("the root build publishes both backend and browser outputs", () => {
  const root = mkdtempSync(join(tmpdir(), "orca-root-build-"));
  roots.push(root);
  const web = join(root, "web");
  const bin = join(root, "node_modules", ".bin");
  mkdirSync(web);
  mkdirSync(join(root, "scripts"), { recursive: true });
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(root, "package.json"), readFileSync("package.json"));
  writeFileSync(join(web, "package.json"), readFileSync("web/package.json"));
  // #523: `vite build && node build-stamp.mjs` is the workspace's build script now, so the fixture must carry the stamp
  // writer the way it carries the two package.json files. The criterion's subject is unchanged: both outputs are published.
  writeFileSync(join(web, "build-stamp.mjs"), readFileSync("web/build-stamp.mjs"));
  // #644 P0.1: the root build now also writes dist/build-info.json, so the fixture must carry that script too. The
  // criterion's subject is unchanged: both outputs are published.
  writeFileSync(join(root, "scripts", "write-build-info.mjs"), readFileSync("scripts/write-build-info.mjs"));
  // The real script reads a package.json and hashes dist/*.js; the fixture's tsc makes that dist, then the real
  // write-build-info.mjs runs against it (unlike the fixture's vite, which the fixture replaces outright).
  writeFileSync(join(bin, "tsc"), '#!/bin/sh\nmkdir -p dist && printf backend > dist/cli.js\n', { mode: 0o700 });
  writeFileSync(join(bin, "vite"), '#!/bin/sh\nmkdir -p dist && printf browser > dist/index.html\n', { mode: 0o700 });

  const build = spawnSync("npm", ["run", "build"], { cwd: root, encoding: "utf8", env: {
    PATH: process.env.PATH, HOME: root, npm_config_cache: join(root, "npm-cache"), npm_config_logs_dir: join(root, "npm-logs"),
    npm_config_userconfig: join(root, "npmrc"), npm_config_globalconfig: join(root, "global-npmrc"),
  } });
  expect(build.status, build.stderr).toBe(0);
  expect(readFileSync(join(root, "dist", "cli.js"), "utf8")).toBe("backend");
  expect(readFileSync(join(web, "dist", "index.html"), "utf8")).toBe("browser");
});
