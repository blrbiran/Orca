# One place prints an Orca command's answer

Orca session `df795fb6` (interactive), 2026-12-23. Base: Orca `f3351d758`. Tester issues #790, #791, #792, #793.

## 1. Problem

`--json` and `--quiet` are global flags, but each `kind: "local"` command is handed the raw streams and decides for itself
whether to honour them. Panel commands go through `printResponse` and are right; local commands are a list of exceptions:
`auth status --json` prints text, `store list --quiet` prints everything, `--help --json` prints text while
`help --json` prints JSON. Fixing the listed commands one by one leaves the next one free to get it wrong.

## 2. Invariants

- I1. With `--json`, a command that is not a stream prints exactly one line on stdout, a JSON object: success, refusal,
  usage error, and help alike. Nothing else reaches stdout.
- I2. `--quiet` prints nothing on stdout when the exit code is 0. With `--json`, the line is still printed: `--json` wins.
  A command that exits non-zero prints its answer whether or not `--quiet` was given (a failing doctor must say why).
- I3. A local command cannot write to stdout itself: its type does not give it stdout.
- I4. Text output without flags, and exit codes, stay as they are, except where §4 names a change.

## 3. Design

```ts
type LocalResult = { response: CliResponseV1; text: (body: unknown) => string; exitCode?: number; next?: ...; request?: ... };
type LocalHandler = (args, io: LocalIo) => Promise<LocalResult>;   // LocalIo has stderr, stdin, env; no stdout
```

`run.ts` renders every `LocalResult` through `printResponse`. A local refusal throws `EntryRejection`; `run.ts` turns it into
the error envelope or the `orca: <code>: <message>` line it is today. Progress a person must see while the command runs (the
login code and URL, build steps) goes to stderr through `LocalIo`.

A second kind, `kind: "stream"`, keeps the raw streams: `dev` hooks and tools whose stdout is a protocol, `control` raw,
`agent init|show|refresh`, `proposal edit`. The kind is part of the registry, so an exception is declared, visible in one place,
and a test lists them; adding one is a reviewed change.

Help: `execute` answers `--help` through the same function as `orca help`, so `--help --json` in any order, at top level or
below, prints `orca-help-v1`.

## 4. Behaviour that changes

- `auth login`, `login`: the code and URL move to stderr. A script reading stdout gets one result line.
- `auth status --json` body: `{ by, expiresAt, expired }`. Never the token.
- `store scrub` with problems: the envelope has status 500 and `ok` false; exit 1 as today.
- Cancelling a prompt exits 130 as today, with an envelope under `--json`.
- The login commands' examples lose the `usage set-cap` line (#790), and a test requires every command's examples to start
  with that command. `release verify`'s help for `--artifact` is corrected to what it accepts.

## 5. Failing observations first

One table-driven test walks the registry. For each non-stream local command, run against isolated roots: `--json` gives
one parseable line on success and on a refusal; `--quiet` with exit 0 gives zero bytes; `--help --json` equals `help --json`.
The walk is over the registry, not a hand list, so a command added later is covered. Red at the base for every command
the issues name.

## 6. Documents

`skills/orca-control/references/output-and-exit-codes.md` and `docs/cli.md` state I1 and I2 and name the stream commands.

# Revision 1 (independent review, 2026-12-23)

Where this section and an earlier one disagree, this section wins.

- **R1 exit codes.** `LocalResult.exitCode` overrides the code derived from the status. With a non-zero code the text (or body) is
  printed even under `--quiet`. A panel error or a cancelled prompt is a `LocalResult` with the panel's status and its exit
  code (2, 130); it is not thrown. `EntryRejection` stays the way to refuse usage (exit 1).
- **R2 no way around the exit.** A result handler gets no stdout. Code that writes `process.stdout` itself (`local/devTools.ts`,
  `decision validate|metrics|compact-reviews`, `plan preview`) is converted: over MCP those writes went into the protocol stream. A test
  scans the sources of non-stream handlers for `process.stdout` and `console.log`.
- **R3 scope.** Every registry entry that is not `stream`. `orca panel`, `orca user` and `orca mcp` are process arms, not commands; an
  uncaught error stays exit 3 with stderr. `help` is exempt from `--quiet`.
- **R4 streams** are `proposal edit`, the `dev` hook and chain commands, and `control get|send`. `agent init|show|refresh` are results.
- **R5 changes to list for users**: a refusal under `--json` prints its envelope on stdout (it printed nothing); `decision metrics --json`
  is wrapped in the envelope; `store restore --dry-run` prints text without `--json`. The `store scrub` line of §4 was wrong and is
  dropped: status 500 with exit 1 exists already.
- **R6 the registry walk** has one fixture per result command and fails when an entry has none. Help examples: the command must
  appear in each example, not start it.
- **R7** shapes other tools parse stay: `release build|use` bodies (`scripts/drill-release-ab.mts`). `auth login` prints its code on
  stderr as progress; `tests/commands/authLogin.test.ts` changes with it.

# Correction 1 (implementation, 2026-12-23, branch feat/1223-cli-exit, base ff1648146)

What the spec left open, as built:

- **C1 answer or refusal.** A body that names no error, returned with an explicit `exitCode`, is the command's answer: its text goes to
  stdout (`store scrub`'s status 500, `decision metrics`' exit 6). A body with a named error keeps the stderr error line, with
  `exitCode` as its code (130 for a cancelled login). A panel error needs no `exitCode`: its status already gives 2.
- **C2 findings on stderr.** `decision validate` and `plan preview` keep one stderr line per finding, and `agent show` passes ccloop's
  stderr through; the same facts are in the `--json` body. `decision metrics` keeps its timing on stderr.
- **C3 one refusal line.** `rejected: <code>: …` (`decision metrics`, `decision compact-reviews`), `orca agents: …`, `orca agent: …`,
  `orca metrics: --repo …` and `orca compact-reviews: --repo …` are now `orca: <code>: …` like every refusal, exit 1 as before. The agent
  commands' code is `agents-refused`.
- **C4 two crashes are answers.** Ctrl-C at `orca login`'s password is `person-login-cancelled`, exit 130 (it was a stack, exit 3). A panel
  refusal of a read inside a local command (`PanelAnswer`) is the panel's answer, exit 2 (it was exit 3).
- **C5 `dev checkpoint`, `resume`, `correct`, `check-append-only`** are streams beside the hook and chain commands of R4; the list is pinned in
  `tests/commands/resultWalk.test.ts`.
- **C6 examples.** Four commands show a step first (`orca requirement show g1   # lists the candidates`). R6's rule is therefore: an example
  contains its command, or is a commented step directly before one that does.
