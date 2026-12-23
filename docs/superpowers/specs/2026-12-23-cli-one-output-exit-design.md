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
