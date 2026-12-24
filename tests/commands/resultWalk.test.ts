// CLI output spec 2026-12-23 §1, R2, R4, R6: one exit prints every command's answer. The registry is walked, so a new command
// is held to it without anyone remembering: a local row without a fixture fails here, and so does a new stream.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { REGISTRY } from "../../src/commands/registry.js";
import { runRegistered } from "../../src/commands/run.js";
import type { CommandDef, CommandIo } from "../../src/commands/types.js";
import { AccountsRejection } from "../../src/panel/accounts/store.js";
import { fakePanel, useFakePanels } from "./fixtures/fakePanel.js";
import { caseFor, removeWorlds, RESULT_FIXTURES } from "./fixtures/resultWorlds.js";
import { loadScaledMs } from "../helpers/loadScale.js";

useFakePanels();
afterAll(removeWorlds);

const words = (def: CommandDef): string[] => [def.domain, ...(def.action === null ? [] : def.action.split(" "))];
const nameOf = (def: CommandDef): string => words(def).join(" ");
const kind = (name: CommandDef["mapsTo"]["kind"]): CommandDef[] => REGISTRY.filter((def) => def.mapsTo.kind === name);

async function run(argv: string[], io: Partial<CommandIo> = {}): Promise<{ code: number | null; out: string; err: string }> {
  const out: string[] = [], err: string[] = [];
  const code = await runRegistered(argv, {
    stdout: (text) => { out.push(text); }, stderr: (text) => { err.push(text); },
    env: { HOME: "/nonexistent", ORCA_PANEL_DIR: "/nonexistent/panel", ORCA_PROJECTS_FILE: "/nonexistent/p.json" }, cwd: "/", stdinIsTTY: false, ...io,
  });
  return { code, out: out.join(""), err: err.join("") };
}

/** stdout is exactly one envelope line. */
function envelopeOf(out: string, at: string): { status: number; body: { error?: { code?: unknown } } | null } {
  expect(out.endsWith("\n") && !out.slice(0, -1).includes("\n"), `${at}: one line, got ${JSON.stringify(out.slice(0, 200))}`).toBe(true);
  const parsed = JSON.parse(out) as { schema: string; status: number; body: { error?: { code?: unknown } } | null };
  expect(parsed.schema, at).toBe("orca-cli-response-v1");
  return parsed;
}

describe("every local command answers through the one exit", () => {
  it("each result command has a fixture, and each fixture a result command", () => {
    expect(Object.keys(RESULT_FIXTURES).sort()).toEqual(kind("local").map(nameOf).sort());
  });

  it("the commands that keep raw streams are these; a new one is a decision, not a default", () => {
    expect(kind("stream").map(nameOf).sort()).toEqual([
      "control get", "control send", "dev chain start", "dev chain stop", "dev chain unlock", "dev check-append-only", "dev checkpoint write",
      "dev correct", "dev gate", "dev level", "dev resume", "proposal edit",
    ]);
  });

  describe.each(Object.keys(RESULT_FIXTURES))("orca %s", (name) => {
    const inWorld = async (which: "argv" | "refused", flags: string[]) => {
      const made = await caseFor(RESULT_FIXTURES[name]!);
      try {
        const argv = which === "argv" ? made.argv : made.refused ?? [...made.argv, "--no-such-flag"];
        return { ...await run([...name.split(" "), ...argv, ...flags], { ...made.io, env: made.env, cwd: made.cwd }), exit: made.exit ?? [0] };
      } finally { await made.done(); }
    };

    it("answers: --json is one line with or without --quiet; --quiet drops only the text of exit 0", async () => {
      for (const flags of [["--json"], ["--json", "--quiet"], ["--quiet", "--json"]]) {
        const { code, out, err, exit } = await inWorld("argv", flags);
        expect(exit, `${flags}: ${err}`).toContain(code);
        expect(envelopeOf(out, flags.join(" ")).body?.error, flags.join(" ")).toBeUndefined();
      }
      const text = await inWorld("argv", []);
      expect(text.exit, text.err).toContain(text.code);
      expect(text.out + text.err).not.toBe("");
      expect(text.out).not.toContain("orca-cli-response-v1");
      const quiet = await inWorld("argv", ["--quiet"]);
      expect(quiet.exit).toContain(quiet.code);
      // help is asked for by name, so --quiet does not silence it (R3).
      if (quiet.code === 0 && name !== "help") expect(quiet.out).toBe("");
      else expect(quiet.out + quiet.err).not.toBe("");
    }, loadScaledMs(120_000));

    it("refuses: --json is one line naming the code; without it the code is on stderr, --quiet or not", async () => {
      for (const flags of [["--json"], ["--json", "--quiet"]]) {
        const { code, out } = await inWorld("refused", flags);
        expect(code).not.toBe(0);
        expect(envelopeOf(out, flags.join(" ")).body?.error?.code).toEqual(expect.any(String));
      }
      for (const flags of [[], ["--quiet"]]) {
        const { code, out, err } = await inWorld("refused", flags);
        expect(code).not.toBe(0);
        expect(out).toBe("");
        expect(err).toMatch(/^orca: [a-z0-9-]+: /m);
      }
    }, loadScaledMs(120_000));
  });
});

// Correction C4: both were a stack and exit 3.
describe("a local command's own exits", () => {
  // Mutation: drop the user-aborted catch in runLogin -> the rejection escapes, red.
  it("Ctrl-C at the password is a cancelled login: exit 130, nothing sent", async () => {
    const panel = await fakePanel({});
    const io = { stdinIsTTY: true, env: { ORCA_PERSON_DIR: panel.dir }, readSecret: async () => { throw new AccountsRejection("user-aborted", 400, "cancelled"); } };
    const argv = ["login", "--name", "ana", "--control-state-dir", panel.dir];
    expect(await run(argv, io)).toEqual({ code: 130, out: "", err: "orca: person-login-cancelled: cancelled; nothing was sent\n" });
    const json = await run([...argv, "--json", "--quiet"], io);
    expect([json.code, envelopeOf(json.out, "login").body?.error?.code]).toEqual([130, "person-login-cancelled"]);
    expect(panel.requests).toEqual([]);
  });

  // Mutation: drop the PanelAnswer arm in runRegistered -> it escapes, red.
  it("a read the panel refuses inside a local command is the panel's answer, exit 2", async () => {
    const panel = await fakePanel({ "GET projects": { status: 503, body: { error: { code: "control-closing", message: "closing", retryable: true } } } });
    const argv = ["project", "register-plan", "a.json", "--project", "web", "--control-state-dir", panel.dir];
    expect(await run(argv)).toEqual({ code: 2, out: "", err: "orca: control-closing: closing\n" });
    const json = await run([...argv, "--json"]);
    expect([json.code, envelopeOf(json.out, "register-plan").status]).toEqual([2, 503]);
  });
});

describe("the commands a panel answers", () => {
  it("each refuses in one envelope line under --json, --quiet or not, and on stderr without it", async () => {
    for (const def of [...kind("read"), ...kind("verb")]) {
      const argv = [...words(def), ...def.positionals.filter((p) => p.required).map(() => "x"), "--control-state-dir", "/nonexistent/state"];
      for (const flags of [["--json"], ["--json", "--quiet"]]) {
        const { code, out } = await run([...argv, ...flags]);
        expect(code, nameOf(def)).toBe(1);
        expect(envelopeOf(out, nameOf(def)).body?.error?.code, nameOf(def)).toEqual(expect.any(String));
      }
      const quiet = await run([...argv, "--quiet"]);
      expect([quiet.code, quiet.out], nameOf(def)).toEqual([1, ""]);
      expect(quiet.err, nameOf(def)).toMatch(/^orca: [a-z0-9-]+: /);
    }
  });
});

describe("help", () => {
  it("--help --json, in any order and place, is orca help <command> --json", async () => {
    for (const def of REGISTRY.filter((row) => !row.raw)) {
      const name = words(def);
      const asked = await run(["help", ...name, "--json"]);
      expect((envelopeOf(asked.out, nameOf(def)).body as { schema?: string }).schema).toBe("orca-help-v1");
      for (const argv of [[...name, "--help", "--json"], [...name, "--json", "--help"], ["--json", ...name, "--help"], ["--help", "--json", ...name], [...name, "--help", "--json", "--quiet"]]) {
        expect(await run(argv), argv.join(" ")).toEqual(asked);
      }
    }
    const top = await run(["help", "--json"]);
    for (const argv of [["--help", "--json"], ["--json", "--help"]]) expect(await run(argv), argv.join(" ")).toEqual(top);
    const domain = await run(["help", "group", "--json"]);
    for (const argv of [["group", "--help", "--json"], ["--json", "group", "--help"]]) expect(await run(argv), argv.join(" ")).toEqual(domain);
  });

  // A step before the command (orca requirement show g1   # lists the candidates) says in a comment what it is for.
  it("each example contains the command it is an example of, or is a commented step before one that does", () => {
    const wrong = REGISTRY.flatMap((def) => {
      const shows = def.examples.map((example) => example.includes(`orca ${nameOf(def)}`));
      return def.examples.filter((example, at) => !shows[at] && !(example.includes(" # ") && shows[at + 1])).map((example) => `${nameOf(def)}: ${example}`);
    });
    expect(wrong).toEqual([]);
  });
});

/**
 * R2: a handler is not handed stdout, so the ways around the exit are the process's own. processIo (run.ts) is the one
 * place that names it.
 */
describe("no command module writes to the process's stdout", () => {
  it("only processIo names process.stdout; nothing uses console.log", () => {
    const files = ["src/commands", "src/agents"].flatMap((dir) => readdirSync(dir, { recursive: true, encoding: "utf8" }).filter((name) => name.endsWith(".ts")).map((name) => join(dir, name)));
    expect(files.length).toBeGreaterThan(50);
    const found = files.flatMap((file) => readFileSync(file, "utf8").split("\n")
      .filter((line) => /process\.stdout|process\["stdout"\]|console\.(log|info|table|dir)\b/.test(line)).map((line) => `${file}: ${line.trim()}`));
    expect(found).toEqual(["src/commands/run.ts: stdout: (text) => { process.stdout.write(text); },"]);
  });
});
