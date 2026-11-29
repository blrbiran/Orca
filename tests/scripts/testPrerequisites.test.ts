import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// #589: test:full used to run 22 files that spawn a sibling ccloop build, then red them all with "ccloop bin not
// found" mixed into product failures. The checker names each missing premise before vitest starts. It is a .mjs
// script (test-affected.mjs imports it), so the test loads it by URL rather than a TypeScript import.
type Problem = { code: string; detail: string; fix: string; blocking?: boolean };
const mod = (await import(/* @vite-ignore */ pathToFileURL(resolve("scripts/testPrerequisites.mjs")).href)) as {
  checkTestPrerequisites: (o: { root: string; tmpdir?: string; env?: Record<string, string | undefined>; requireCcloop?: boolean }) => { ok: boolean; problems: Problem[] };
};

const base = mkdtempSync(join(tmpdir(), "orca-prereq-"));
const root = join(base, "Orca");
const ccloop = join(base, "ccloop");
beforeAll(() => { mkdirSync(root, { recursive: true }); });
afterAll(() => rmSync(base, { recursive: true, force: true }));

describe("the test:full premise checker (#589)", () => {
  it("names a missing sibling ccloop build instead of letting 22 files fail", () => {
    const r = mod.checkTestPrerequisites({ root, tmpdir: "/tmp", env: {} });
    expect(r.ok).toBe(false);
    expect(r.problems.map((p) => p.code)).toContain("ccloop-bin-missing");
    expect(r.problems.find((p) => p.code === "ccloop-bin-missing")!.fix).toContain("npm ci");
  });

  it("dist/cli.js without the fake-codex fixture is a named premise too", () => {
    mkdirSync(join(ccloop, "dist"), { recursive: true });
    writeFileSync(join(ccloop, "dist", "cli.js"), "");
    const r = mod.checkTestPrerequisites({ root, tmpdir: "/tmp", env: {} });
    expect(r.problems.map((p) => p.code)).toContain("ccloop-fixture-missing");
  });

  it("a built checkout with its fixture passes", () => {
    mkdirSync(join(ccloop, "tests", "fixtures"), { recursive: true });
    writeFileSync(join(ccloop, "tests", "fixtures", "fake-codex.mjs"), "");
    expect(mod.checkTestPrerequisites({ root, tmpdir: "/tmp", env: {} })).toEqual({ ok: true, problems: [] });
  });

  it("an ORCA_CCLOOP_BIN that does not exist says where the path came from", () => {
    const r = mod.checkTestPrerequisites({ root, tmpdir: "/tmp", env: { ORCA_CCLOOP_BIN: join(base, "missing.js") } });
    expect(r.problems.find((p) => p.code === "ccloop-bin-missing")!.detail).toContain("ORCA_CCLOOP_BIN");
  });

  it("a long macOS TMPDIR is a named note, not a refusal: the setup fallback already covers it (#589 criterion 7)", () => {
    const long = "/private/var/folders/3q/78bzppn50l3b8xxv5221g34c0000gp/T";
    const r = mod.checkTestPrerequisites({ root, tmpdir: long, env: {}, requireCcloop: false });
    expect(r.problems.map((p) => p.code)).toEqual(["tmpdir-socket-too-long"]);
    // The note is reported (silence would hide the fallback) but must not refuse the run: rejecting a premise that
    // tests/setup/socketSafeTmp.ts already meets made every full gate need a hand-set TMPDIR.
    expect(r.problems[0].blocking).toBe(false);
    expect(r.ok).toBe(true);
  });

  it("a blocking premise beside a note still refuses, and names the note separately", () => {
    const long = "/private/var/folders/3q/78bzppn50l3b8xxv5221g34c0000gp/T";
    // The sibling ccloop exists by now (the criteria above created it), so the blocking premise is named explicitly
    // instead of relying on file order.
    const r = mod.checkTestPrerequisites({ root, tmpdir: long, env: { ORCA_CCLOOP_BIN: join(base, "missing-dist.js") } });
    expect(r.ok).toBe(false);
    expect(r.problems.map((p) => [p.code, p.blocking])).toEqual([["tmpdir-socket-too-long", false], ["ccloop-bin-missing", undefined]]);
  });
});