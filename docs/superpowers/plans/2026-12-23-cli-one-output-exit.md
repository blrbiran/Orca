# CLI one output exit: implementation plan

**Spec:** `docs/superpowers/specs/2026-12-23-cli-one-output-exit-design.md`; its Revision 1 wins. Base `ff1648146`.

**Goal:** every local command that is not a declared stream returns a `LocalResult`; `run.ts` prints it once through
`printResponse`. No handler can reach stdout, and no handler keeps its own `--json` / `--quiet` branch.

## Shape

- `types.ts`: `LocalResult`, `LocalIo = Omit<CommandIo, "stdout">`, `LocalHandler` returns a `LocalResult`; `StreamMapping`
  (`kind: "stream"`, `StreamHandler` with the raw io and an exit code).
- `output.ts`: `printResponse` takes `exitCode`; it decides `--json` first, then `--quiet` (only for exit 0), then text.
  A body that names no error, returned with an explicit exit code, is the command's own answer: its text is printed.
  `answered(body, text, exitCode?)`, `panelAnswered(answer, text)` build a `LocalResult`; `printLocal` renders one.
- `run.ts`: calls the handler with an io that has no stdout (also at run time), prints the result; refusals and help use the
  same function. `help` ignores `--quiet`.

## Steps (tests first in each)

1. `output.test.ts`: `--json` over `--quiet`, the exit code override, text on a non-zero exit under `--quiet`.
   `help.test.ts`: `--help --json` in any order. Then types, output, run, help.
2. `tests/commands/resultWalk.test.ts` with `tests/commands/fixtures/resultWorlds.ts`: one fixture per result row (a success and a
   refusal, in a fresh isolated root each); fails for a row without one, for a fixture without a row, and when the declared
   streams change. Plus the source scan and the example rule. Red at the base.
3. Convert `status`, `doctor`, `person`, `local/{gc,store,release,orphans,groupMembershipExit,commandRetry,addProject,
   removeProject,registerPlan,dev,devTools}`, `agents/command`. Tests that call a handler directly go through
   `tests/helpers/printed.ts`.
4. Streams: `proposal edit`, the `dev` domain, `control get|send` declare `kind: "stream"`.
5. `domains/meta.ts` examples and the `release verify --artifact` help; `generate.ts` states the output rules and lists the
   streams; `npm run gen:cli-docs`; the hand-written head of `docs/cli.md`.
6. Mutations in a `git clone --local` copy; typecheck; the tests of every touched module.

## Review focus

- Body shapes other tools parse stay: `release build|use` (`scripts/drill-release-ab.mts`), the exit codes the pre-commit hook and
  `scripts/verify-panel.ts` read, `entry/mcp.ts` (one JSON line from the captured stdout).
- Importing the CLI stays cheap: handlers load on demand (`tests/commands/startupLoadSet.test.ts`).
- Text on stdout and exit codes without flags do not change, except where the spec says so.
