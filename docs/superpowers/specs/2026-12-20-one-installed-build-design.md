# One installed build: the `orca` command runs what the panel runs

Session `orca-dev-1220b` (2026-12-20, base: main after `fix(dev): checkpoint write's help ... (#709)`). Rev 1.
Issues: #646 (the `/summary` criterion and the Web dead branch), #644 criterion 3. Status: draft for independent review.

## 1. Problem

Two Orca builds run side by side on every installation that uses releases:

- the `orca` command on `PATH` is `<checkout>/bin/orca` (via `npm link`), which runs `<checkout>/dist/cli.js` -- the
  last `npm run build`;
- the panel service runs `<panel dir>/releases/<id>/dist/cli.js` (`run.sh`), the release `orca release use` selected and
  `orca panel restart` loaded.

They differ whenever someone builds without deploying (every development iteration, and every tester update until the
deploy steps run), and between `orca release use` and `orca panel restart` (the switch prints `run: orca panel restart`
and stops). Because the CLI is usually the newer one, the CLI carries compatibility code for older panels, and that code
keeps the old unbounded reads alive:

| Where | What an older panel gets instead |
|---|---|
| `src/commands/narrowReads.ts` `readGroupIds`, `resolvePanelIds`, `readGroupRevision`, `readRunGroup` | `GET summary` (every group derived, ~1 MB at 200 archived groups) or a scan of every group view |
| `src/commands/domains/reads.ts` `runEntryOf` | the group view |
| `src/commands/domains/reads.ts` `groupListProbe` -> `readCompactGroupList`, `readCurrentGroupList` | `GET summary` |
| `src/commands/status.ts` `sharedCompactHealth` | `GET work-health` (V1), then `GET summary` + `GET recovery` |

The panel keeps `GET /api/control/work-health` (V1) only for that fallback. The Web keeps a second poll path
(`OPEN_READ = false`: `fetchControlSummary` + the `summary` reducer event) and a second Tasks history path
(`scopedTasksHistory = false`) that production never takes (`web/src/controlState.ts:19`, `web/src/App.tsx:239`); only
tests reach them. Tester #646 kept measuring `GET /summary` (1,013,432 B) because it is still reachable.

Failing observations today:

- O1. `npm run build` in the checkout, no deploy: `orca status` runs the new code against the old panel; a read whose
  route the old panel lacks silently takes the unbounded path, and nothing says the two builds differ.
- O2. `orca release use --artifact <new>`: until a separate `orca panel restart`, the CLI (still the checkout) and the
  panel (still the old release) differ; a person who stops after the printed `run:` line keeps the old panel.
- O3. A dispatched agent, a ccmem/ccloop level hook (`PATH_LEVEL_HOOK_COMMAND`) or the MCP server runs `orca` from
  `PATH`: the checkout's build, not the panel's.

## 2. If this were designed from the start

An installation has one Orca build. The command, the panel, the Web bundle (served by the panel from its own release)
and the skill all come from it; a checkout's newer build is a candidate until it is deployed. Then no read needs to
know "an older panel", a deploy is one decision, and "what am I running" has one answer.

## 3. Decisions

**D1. `bin/orca` runs the current release.** The launcher (what `npm link` puts on `PATH`) reads the release pointer
`${ORCA_PANEL_DIR:-$HOME/.orca/panel}/releases/current` (a plain file holding an absolute path, written atomically by
`switchCurrentRelease`). When it names a directory whose `dist/cli.js` is a regular file, the launcher execs that file
with the same node selection as today. Otherwise it runs its own checkout's `dist/cli.js`, as today. No new file is
written; nothing on `PATH` changes; a tester gets it from `git pull` + `npm run build`.

- Exceptions that run the launcher's own checkout:
  - `ORCA_CLI=checkout` -- the development escape (and the way out when the current release cannot start: `ORCA_CLI=checkout orca release use --artifact previous`).
  - `orca release build` -- its subject is the checkout; packaging must use the checkout's own packaging code (a
    release's packager does not know a newer checkout's layout).
- When the pointer exists but names no usable `dist/cli.js`, the launcher prints one line to stderr
  (`orca: release <path> has no dist/cli.js; running the checkout's build -- orca release use fixes the pointer`) and runs
  the checkout. Fail loud, but never leave a person without a working `orca` to repair it.
- When delegating, the launcher exports `ORCA_CLI_CHECKOUT=<its checkout>`. `cliCheckout()` (status, doctor) honours it,
  so the checks about the checkout (built dist, Web bundle against its sources, ccloop pin under its `node_modules`,
  skill version) still read the checkout the person works in, and keep saying when it has a build the panel does not
  run. Nothing else reads it.
- Cost: two `[ -f ]` tests and one `read` per invocation (sub-millisecond); measured in the plan's acceptance.
- Orca's own development hooks run `tsx src/cli.ts` and the tests spawn `tsx src/cli.ts` (`tests/helpers/runCli.ts`); neither
  goes through `bin/orca`, so development of unreleased code is unaffected.

**D2. `orca release use` restarts an installed service.** Switching the release is the deploy; the restart is not a
second decision. After the pointer moves, when the service is installed (`servicePaths(env).configFile` exists), `release
use` runs the same code path as `orca panel restart` and reports its result; `--no-restart` keeps today's behaviour and
prints the `run: orca panel restart` line. No service installed (development, tests with a redirected `ORCA_PANEL_DIR`):
nothing to restart, the line is not printed. A failed restart exits 1 after the switch, naming `orca panel restart`; the
pointer stays switched (the switch already succeeded and is what the next restart loads).

**D3. `--artifact newest`.** Beside `current` and `previous`, `orca release use` takes `newest` (`newestRelease`, the
retention rule's own order). The deploy becomes `npm run build && orca release build && orca release use --artifact
newest` -- three commands, none of which needs a path copied from the output.

**D4. The CLI drops every older-panel fallback in the table of §1**, and the panel drops `GET /api/control/work-health`
(V1). A `route-not-found` the CLI receives from the panel is answered once, in the socket client, as
`panel-build-mismatch`: `the panel has no <route>: it runs a different Orca build than this command; run orca status`.
`orca status` already names both builds (`service-code`). The status checks always use `work-health-v2`; the
`compactWorkHealth` switch and the `sharedSummary` path go.

**D5. `orca group list --full` goes.** Its documented purpose is "the complete legacy summary, including archive
details"; a group's details are `orca group show`. `GET /api/control/summary` stays on the panel: it is the complete
read the panel tests use as their state oracle (43 test files name it), no product path calls it after this change, and
an unused route costs nothing at run time. Its doc comment says so.

**D6. The Web keeps one read path.** Delete `OPEN_READ`, `SCOPED_TASKS_HISTORY` / the `scopedTasksHistory` prop and the
branches only their `false` values reach (`fetchControlSummary`, the `summary` reducer event if nothing else sends it,
the unscoped Tasks history walk). Tests that pinned the `false` branches go with them; tests of the remaining path
stay.

## 4. Invariants

- I1. With a usable current release, `orca <anything but release build>` executes that release's `dist/cli.js`.
- I2. Without one (or with `ORCA_CLI=checkout`), it executes the launcher's checkout, byte-for-byte as today.
- I3. `orca release use` with an installed service leaves the panel running the switched-to release, or exits 1 naming
  `orca panel restart`.
- I4. No CLI read path issues `GET summary`, `GET work-health`, or a per-group scan to answer a question a narrow
  route answers.
- I5. The deploy writes nothing new outside what `release use` and `panel restart` already write (registered in their
  specs); the launcher writes nothing.

## 5. Acceptance (each must be shown to fail on the code before it)

- A1. Launcher, with a temporary `ORCA_PANEL_DIR` holding a fake release whose `dist/cli.js` prints a marker and
  `ORCA_CLI_CHECKOUT`: `orca status`-like argv runs the release (marker, checkout exported); `release build` runs the
  checkout; `ORCA_CLI=checkout` runs the checkout; no pointer runs the checkout silently; a pointer to a directory without
  `dist/cli.js` runs the checkout with the one stderr line. Mutation: drop the delegation -> red.
- A2. `release use` with a fake installed service: the restart path runs once and its exit code is reported;
  `--no-restart` prints the `run:` line and does not restart; with no service it neither restarts nor prints. Mutation:
  skip the restart -> red.
- A3. `release use --artifact newest` selects the newest release by packaging time. Mutation: pick the first -> red.
- A4. Each deleted fallback: a fake panel answering `route-not-found` yields `panel-build-mismatch` (exit 1/2 as the
  read client maps it), and no request to `summary` is made. Mutation: restore one fallback -> red.
- A5. `orca status` against a panel issues exactly one `work-health-v2` request and no `summary`/`work-health`.
- A6. Web: production poll and Tasks history requests unchanged (existing request-sequence tests stay green); no
  `/api/control/summary` request from any Web test path.
- A7. Real installation (this machine): after the deploy, `which orca` -> launcher; `orca version` (or `status`'s
  `service-code` build) equals the running panel's build; with a newer unreleased build in the checkout, `orca status`
  still reports it (D1's `ORCA_CLI_CHECKOUT`).

## 6. Not in scope

- Moving `.orca/chains` out of the repository.
- The Web's tolerance of older-panel answers (optional fields): the bundle is served by its own panel, so these are
  harmless; removing them is a separate cleanup.
- `GET /api/control/summary` itself (D5).
- Making `release build` validate the checkout (fresh dist/web, ccloop pin): `status` keeps doing it.

## 7. Cost and what it buys

Buys: the skew class of O1–O3 disappears for every installation that deploys a release; the compatibility branches in
§1 (CLI, status, panel V1 route, two Web paths) and their tests are deleted; deploy is three commands with no copied path
and no forgotten restart. Costs: the launcher grows by a few lines of shell; `release use` gains a restart (contract
change, opt-out `--no-restart`); `group list --full` is removed; a developer who wants the checkout's unreleased CLI writes
`ORCA_CLI=checkout` (or `node dist/cli.js`); README and docs change.

## 8. Independent review of rev 1 and rev 2 (supersedes §3–§5 where they differ)

Review (independent subagent, same session, read-only against this worktree): 3 blocking, 9 should-fix, 4 minor. Its
finding 10 ("the Web flags are already gone") read this worktree while the D6 deletions were in progress; on main
`OPEN_READ` and the `scopedTasksHistory` prop were live (checked at the base revision), so D6 stands as written.

The blocking findings all come from D1, and so do most of the should-fix ones:

- B1. A current release built before this change does not know the delegation. `node <release>/dist/cli.js status`
  exits 1 today (`ccloop: none installed under <release>/node_modules`: the closure carries no `.package-lock.json`)
  and warns falsely about the Web bundle (a manifest hash compared with a build-stamp digest). A `git pull` would turn
  every tester's `orca status` red until a new release is current.
- B2. The ccmem/ccloop level hook runs `orca dev level` from `PATH`; its checkpoint instruction is built from the
  running package root (`src/level/invocation.ts`), which in a release has no `src/` and no `tsx`.
- B3. `cliCheckout()` would have to mean both "this build" (`orca version`, schema) and "the person's checkout"
  (dist, Web, ccloop pin, skill).
- S12/M16. Long-lived CLI processes (`mcp serve`, `dev chain start`, `panel logs -f`) would run from directories the
  retention rule may prune; the skill would still come from the checkout.

**Rev 2 decision: D1 is withdrawn.** Every one of these is a place where the CLI is, by design, the development
checkout's tool (hooks, chains, build checks, the skill source). Making the installed command a release would spread
a second notion of "the checkout" through all of them -- more lasting complexity than the skew it removes. The skew
does not need to be impossible; it needs to be short, loud and one command from fixed. Rev 2 keeps `orca` = the
checkout and gets the same deletions from that:

- **D1' (replaces D1). The skew is named, not tolerated.** `orca status`'s `service-code` check, with a release
  selected, also compares this checkout's `dist/build-info.json` (commit + builtAt) with the selected release's. When
  they differ: `warn service-code: this checkout's build <a> is not deployed; the panel runs the release built from <b>`
  with fix `orca release build && orca release use --artifact newest`. The Web check's fix text with a release selected
  names the same deploy instead of `orca panel restart`, which cannot help there (finding 11). Without a release the
  existing `panel-stale` / `dist-stale` lines already say it.
- **D2' (replaces D2).** After the pointer moves, `release use` restarts the panel **only when one is running**: the
  `panel.json` under the (redirectable) panel dir names a live pid. It runs the switched-to build's own restart as a
  child -- `<node> <new current>/dist/cli.js panel restart` with the same environment -- so the deployed build renders
  its own service files (finding 5). The child's output goes to stderr; the exit code is reported (`restart:` in the
  `--json` body, one line in text), so `--json` stays one envelope (finding 6). No running panel (stopped on purpose,
  never installed, a test's redirected panel dir): no restart, and the `run: orca panel restart` line as today
  (findings 6, 15). `--no-restart` keeps today's behaviour. A failed restart exits 1 after the switch, naming
  `orca panel restart`.
- **D3** as rev 1, through the one ordering (`newestRelease`); the text output already names the chosen directory.
- **D4' (replaces D4).** The older-panel fallbacks go as listed. The hint lives only in the session read the CLI's own
  commands use (`openSession().read`, `src/commands/panelCommand.ts`): a `404 route-not-found` there keeps its body and
  exit 2 and adds `(the panel runs a different Orca build than this command -- orca status names both)`. Raw
  `orca control get/send`, MCP operations and status's own requests are untouched (finding 7). `orca doctor` moves to
  the same current-work facts as `status` (it was on the history-wide V1 facts only because the compact read was
  introduced for status first); with it go `GET /api/control/work-health`, `formatWorkHealth`'s V1 branch and
  `workHealthFacts`/`workHealthSchema` when nothing else uses them (finding 9).
- **D5' (extends D5).** `identifyPanel` (`panel status`, install/restart confirmation, `waitForPanel`'s 200 ms poll)
  asks `GET health` -- fixed cost, always mounted by the service panel -- instead of `GET summary` (finding 8). Then no
  product path reads `/summary`; it stays as the test suites' complete-state read.
- **D6** as rev 1.

Invariants (rev 2): I1/I2 are withdrawn. I3': `release use` with a running panel leaves it running the switched-to
release, or exits 1 naming `orca panel restart`; with none, it starts nothing. I4 and I5 stand, I4 now including
`identifyPanel`.

Acceptance (rev 2), each shown to fail on the code before it: A1 withdrawn. A2': a running fake panel (live pid in a
redirected `panel.json`) gets exactly one child `panel restart` from the new release's entry, `--json` stays one
envelope with `restart.exitCode`; a stopped one gets none and the `run:` line; `--no-restart` none. A3, A4 (in the
session read; raw `control get` unchanged), A5 (status and doctor: one `work-health-v2`, no `summary`/`work-health`),
A6 stand. A7': on this machine, a checkout built after the deployed release shows the D1' warning; after the deploy it
is ok. A8: `identifyPanel` makes no `summary` request.

Not in scope (rev 2 additions): chains' `tsx src/cli.ts` spawn from a release (pre-existing, finding 2's aside); a
release whose own `status` run fails its ccloop check (B1 is only reachable by running a release's CLI directly, which
rev 2 no longer does).

## 9. Re-review of rev 2 (same reviewer, read-only): 0 blocking, 6 should-fix, 4 minor -- all adopted

- "Running" (D2'): `identifyPanel(panel.json).answering`, the one definition `panel status` uses (cheap after D5'), not
  a bare pid (a crash leaves panel.json; a pid can be recycled).
- The restart child is a seam (`runChild`) in `runReleaseUse`; tests assert its argv (`process.execPath`, the *new*
  current's `dist/cli.js`, `panel restart`) and its env, and never spawn a real child. `process.execPath` is the node;
  the environment is inherited. The child's output goes to stderr in text and `--json` modes. The one real run stays in
  `realSmoke`, which drops its explicit second restart and asserts the `restart` field.
- D1' compares the two `dist/build-info.json` by `treeSha256` (commit + dirty when either lacks it), never `builtAt`
  (every rebuild of identical sources would warn). The message names both commits.
- D4': re-home the type `currentWorkFacts` borrows from `WorkHealthFacts` before deleting V1; `doctor` deliberately
  changes its `panel` line to "(N current groups; history not checked)" and its `work` waits to the current-work rule
  (confirm waits); A5 asserts doctor's new text.
- D5': `identifyPanel` treats a socket 404 `route-not-found` as answering (a liveness question); `GET health` reads
  bounded store PRAGMAs and counters, not nothing.
- Not in scope, said plainly: O3 remains -- dispatched agents and the ccmem/ccloop hooks run the checkout's build;
  D1' is the signal of the skew.
