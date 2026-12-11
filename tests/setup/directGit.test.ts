import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { expect, it } from "vitest";

const setupUrl = new URL("./directGit.ts", import.meta.url).href;

function pathAfterSetup(path: string): string {
  return execFileSync(process.execPath, [
    "--experimental-strip-types", "--input-type=module", "--eval",
    `import ${JSON.stringify(setupUrl)}; process.stdout.write(process.env.PATH);`,
  ], { encoding: "utf8", env: { ...process.env, PATH: path } });
}

it.runIf(process.platform === "darwin")("redirects the Apple git shim to the executable selected by xcrun (#680)", () => {
  const dir = mkdtempSync(join(tmpdir(), "shim-"));
  symlinkSync("/usr/bin/git", join(dir, "git"));
  const path = `${dir}${delimiter}/usr/bin`;
  const [first, ...rest] = pathAfterSetup(path).split(delimiter);
  expect(dirname(first!)).toBe(tmpdir());
  expect(rest.join(delimiter)).toBe(path);
  const real = execFileSync("/usr/bin/xcrun", ["--find", "git"], { encoding: "utf8" }).trim();
  expect(realpathSync(join(first!, "git"))).toBe(realpathSync(real));
});

it("leaves PATH byte-for-byte unchanged when the first git is a non-shim executable (#680)", () => {
  const dir = mkdtempSync(join(tmpdir(), "nonshim-"));
  writeFileSync(join(dir, "git"), "#!/bin/sh\nexit 0\n", { mode: 0o700 });
  const path = `${dir}${delimiter}/usr/bin`;
  expect(pathAfterSetup(path)).toBe(path);
});
