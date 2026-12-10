# #644 round 13 qualification: graph, control RPCs, release identity, local hashing

2026-12-10 · Orca session `c06c9c13`. These are scoped qualification results, not production performance numbers or a release verdict. All fixtures were disposable; no model, SSH, daemon, live data or production configuration was used.

## Scheduler boundary

Orca base `bf450990` (`docs(handoff): record the two cycle cuts and bounded qualification evidence (#644)`). In `node --input-type=module`, run `closureOf(process.cwd(), file, {readText})` and `notCacheableReason` from `scripts/testResultsCache.mjs` on `tests/scheduler/graph.test.ts`: the original reaches 61 paths and has the spawn veto. After the cut in `refactor(scheduler): keep the task graph below the plan reader (#644)`, the import closure no longer reaches the plan reader. The new eligibility criterion is red on the old source and independently red in a clone when the graph test's reader type import returns. The source mutant restores the type import in `src/scheduler/graph.ts`, and `node scripts/check-imports.mjs --json` on the tightened baseline reports exactly the three restored cyclic edges and exits 1. Neither mutation modifies the candidate tree. The separate guard commit selects the eligibility criterion when the graph test alone changes. Existing behavioral assertions were retained.

`TMPDIR=/tmp ORCA_TEST_ALLOW_LIVE_PANEL=1 ORCA_CCLOOP_BIN=<exact pin>/dist/cli.js npm test -- --base bf450990 --maxWorkers=4 --reporter=dot` on the graph slice selected 83 files: 816 passed, 0 skipped, 17 deferred, exit 0. The review fix's affected gate against the graph slice selected 13 files: 108 passed, 0 skipped, 4 deferred, exit 0. `node scripts/check-imports.mjs` exit 0: 176 → 173 cyclic edges, 97 → 96 files in cycles, largest 20 → 19, total components still 18, existing boundary exceptions still 3, Web graph 91. In a normal private clone of the guard fix, select just the graph test and its guard by adding an inert comment to the graph test. Two unchanged `npm test -- --base HEAD --maxWorkers=2 --reporter=dot` runs with the same pin both exited 0; `.git/orca-gate/last-run.json` recorded no reuse on the first and `reused.root: ["tests/scheduler/graph.test.ts"]` on the second. This establishes one actual file reuse, not a broad gate-time gain.

## Control: the cost is not just evidence parsing

Orca `bf450990` and the exact ccloop pin build `f49f748d30ed08a5ea8f2d158834a354f2b4bdb5`, Node 24.22.3 on Darwin arm64:

```sh
# Use a new private temporary file; only method, response size and elapsed time are recorded.
TMPDIR=/tmp ORCA_CCLOOP_BIN=<pin-realpath>/dist/cli.js R13_CONTROL_TRACE=<private-file> \
  NODE_OPTIONS=--require=<this-repo>/docs/research/2026-12-10-control-rpc-trace.cjs \
  ./node_modules/.bin/vitest run tests/flow/flowRunE2E.test.ts --maxWorkers=1 --reporter=dot
```

One complete draft→work→check scenario passed 1/1 with the real ccloop executable and fake provider. The preload observes callback-form `execFile` calls to the pinned control binary. It preserves the existing `execFile` promisifier: a first invalid probe that did not preserve it failed before the vault snapshot and is not included. The successful run saw 120 successful control calls; 58 `capabilities` (p50 105.93 ms, 6,450 ms summed), 30 `read-evidence` (p50 104.35 ms, p95 127.47 ms, maximum response 8,149 B), 11 `read-task-result-evidence` (p50 118.71 ms), and 10 `collect`. Counts depend on fixture pump cadence. Sums overlap and are not latency attribution. This did not split process startup from ccloop work, measure resources under user load, or benchmark a new batch method.

The named live candidate is `orchestrationPump.ts`'s per-pass `flow.refreshAgents()` via `createPanelFlow`, not every call to capabilities. Split caller counts and idle/ready/waiting arms next, preserving agent-table changes, required authorization probes, scheduled and explicit starts, open work on paused/done runs, and existing outage diagnostics. Do not use a TTL to authorize dispatch. Explore a bounded evidence batch only against the real ref distribution: manifests/settlements and task-result capability scopes differ; do not merge their authority. The existing output cap counts encoded bytes. No protocol change, no new daemon, no repin or ledger/index change.

## ccmem: a release pointer is not running identity

`/usr/local/bin/node docs/research/2026-12-10-ccmem-loaded-release-probe.mjs <ccmem-local-clone> <private-scratch>` (ccmem `bf673551b763489efa8e1411d4b490622a9d3dea`, Node 24.13.0) exit 0. Use without reload gave pointer/plist A and fake loaded B. Use with reload loaded A from the plist, and rollback with reload restored fake loaded B. Moving the use reload before plist publication in a separate `git clone --local` copy made that same command exit 1 on `loaded program after use` (B instead of A). The fake only reads/writes its private record for one fixed job; no claimant, real daemon, database, legacy stop or real supervisor was used. Separation by a second label implemented solely by a fake was rejected on design review. This probe does not qualify exclusion, admission, or production rollback. Design: `2026-12-10-ccmem-supervisor-qualification-design.md`.

## SyncSkill: repeated reads confirmed, payoff on this arm too small to justify a change

`node --import tsx docs/research/2026-12-10-syncskill-local-hash.mjs <exact-syncskill-source> <private-scratch>` on `088184d551e63eb08a81ab1cc18b2fb7e4d6c94d`, Node 24.22.3, exit 0. `pushToServers` dry-run over 12 synthetic skills with one 64 KiB payload and one tiny SKILL.md each, same source bytes; transport double refuses any call. For 1, 4, 12 targets, reads were 24, 96, 288 and read bytes were 786,648, 3,146,592, 9,439,776. The corresponding single-call wall times, including dry-run output, were 12.77, 11.43 and 31.67 ms, not a p50 or a clean timing comparison. This shows duplicate hash input work, not worthwhile end-to-end savings for a snapshot store. Defer a shipping change until a representative multi-target input shows local resolution/hashing material relative to copying, transfer and publication. If reopening, use one immutable operation-scoped source identity, not mtime-only cross-host caching; changes made by pull and remote-specific conflicts must remain visible. No product change or SSH use.
