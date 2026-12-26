// #644 round seven: what a short-lived CLI process loads before it answers. Why it matters: an agent runs `orca --help`,
// `orca status` and `orca version` again and again, and each start paid for modules the command never uses -- the flow
// engine and yaml (via `orca schedule`'s id helper in the registry), and the whole panel server with its control plane
// (via the service config's argument check, which `orca status` reaches). Measured at this commit with dist and a load
// counter: --help 344 -> 190 files, status 735 -> 215; wall p50 at load ~140: --help 224 -> 166 ms, status 1099 -> 636 ms.
// Second cut (split-reason meanings and PanelAnswer to leaves): --help 190 -> 161 files, 142 -> 119 ms at load ~43.
// The test counts what node actually loads (a load hook), not a static import graph, so a dynamic import counts only
// when it runs.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { loadScaledMs } from "../helpers/loadScale.js";

const HOOK = "data:text/javascript," + encodeURIComponent(
  'import { registerHooks } from "node:module"; import { writeFileSync } from "node:fs"; const seen = [];' +
  ' registerHooks({ load(url, context, next) { if (url.startsWith("file:")) seen.push(url); return next(url, context); } });' +
  ' process.on("exit", () => writeFileSync(process.env.ORCA_TEST_LOAD_LIST, seen.join("\\n")));',
);

/** The roots of the heavy closures: the panel server, the control store, the flow kernel, the schedule model (flow templates, yaml). */
const HEAVY = ["src/panel/server.ts", "src/control/store.ts", "src/flow/kernel.ts", "src/control/schedules/model.ts"];
/** The split validator (for explainSplitReason) and the panel session client (for PanelAnswer). */
const HELP_HEAVY = ["src/control/requirementSplit.ts", "src/commands/panelCommand.ts"];

/** The repository-relative src/ files one node process loads, and its exit code. */
function loaded(nodeArgs: string[]): { files: string[]; packages: string[]; status: number | null; stderr: string } {
  const dir = mkdtempSync(join(tmpdir(), "orca-load-"));
  const list = join(dir, "loaded.txt");
  const root = resolve(".");
  const run = spawnSync(process.execPath, ["--import", "tsx", "--import", HOOK, ...nodeArgs], {
    cwd: root, encoding: "utf8", env: { ...process.env, ORCA_TEST_LOAD_LIST: list },
  });
  const urls = readFileSync(list, "utf8").split("\n").filter((line) => line !== "");
  rmSync(dir, { recursive: true, force: true });
  const prefix = `file://${root}/`;
  return {
    files: urls.filter((url) => url.startsWith(`${prefix}src/`)).map((url) => url.slice(prefix.length)),
    packages: urls.filter((url) => url.includes("/node_modules/")), status: run.status, stderr: run.stderr,
  };
}

describe("a CLI start loads only what its command needs (#644 round seven)", () => {
  it("orca --help loads no panel server, control store, flow kernel, schedule model or yaml, and stays under its measured size", () => {
    const { files, packages, status, stderr } = loaded(["src/cli.ts", "--help"]);
    expect(stderr).toBe("");
    expect(status).toBe(0);
    expect(files).toContain("src/commands/registry.ts");
    expect(files).toContain("src/control/schedules/scheduleId.ts");
    for (const heavy of HEAVY) expect(files).not.toContain(heavy);
    expect(packages.filter((url) => url.includes("/node_modules/yaml/"))).toEqual([]);
    // The registry's read rows format with these; each pulls in far more than the formatter it needs (second cut).
    for (const heavy of HELP_HEAVY) expect(files).not.toContain(heavy);
    // 151 measured (180 after the first cut, 262 before it). A ratchet with headroom: a new static import of a heavy
    // module lands above it.
    // 161 (2026-12-19): the usage-settlement schemas moved into their own leaf module so the wire protocol does not
    // load settlement logic; the help path already loaded both halves, the split adds that one file.
    // 163 (2026-12-19 evening): two one-rule wording leaves the help path's formatters import, `src/commands/confirmWait.ts`
    // (#668 follow-up) and `src/memory/memoryState.ts` (#748); measured by diffing the loaded list at the 161 commit and
    // at the handoff commit. The ratchet was not raised with them because no gate selected this file.
    // 165 (2026-12-23, CLI output spec): help prints through the one printer every command uses, `src/commands/output.ts`, and
    // its table of next steps, `src/commands/errorNext.ts`; both are leaves.
    // 166 (2026-12-25): `src/control/taskCommands.ts`, what a corrected command list changes, split out of observedPathAmendment.ts.
    // 167 (2026-12-26): `src/control/wallClock.ts`, a leaf: the one time-zone conversion usageCalendar.ts and checks/cron.ts share (#818).
    expect(files.length).toBeLessThanOrEqual(167);
  }, loadScaledMs(60_000));

  it("the service command module that orca status loads does not load the panel server", () => {
    const { files, status, stderr } = loaded(["--input-type=module", "-e", "await import('./src/service/command.ts')"]);
    expect(stderr).toBe("");
    expect(status).toBe(0);
    expect(files).toContain("src/service/config.ts");
    expect(files).toContain("src/panel/panelArgs.ts");
    for (const heavy of HEAVY) expect(files).not.toContain(heavy);
    // 31 measured (491 before the first cut).
    // 37 (2026-12-23): `orca release use` asks whether the live store can migrate (estimateMigration.ts and the schemas under it).
    // It had pulled in the whole migration file (43); no gate selected this test then.
    // 38 (2026-12-24): `src/service/loginPath.ts`, a leaf of node builtins (spec 2026-12-24 checks decide, P1).
    expect(files.length).toBeLessThanOrEqual(38);
  }, loadScaledMs(60_000));
});
