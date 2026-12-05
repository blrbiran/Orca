# Four-repository maintenance baseline

Issue #644 / #660 · 2026-12-05 · Orca session `4d9a89f2`. This is the source-footprint denominator for the redesign. Use each pinned observation below, or repeat the same classification at a later commit. Count tracked regular Git blobs only. Installed dependencies, build outputs, packaged fixtures outside the named test paths, documentation prose and generated lockfiles are outside these buckets.

| Repository | Observation commit | Runtime files / bytes | Tool files / bytes | Test files / bytes | Fixture files / bytes |
| --- | --- | ---: | ---: | ---: | ---: |
| Orca | `e1a43127` | 728 / 9,262,524 | 42 / 445,155 | 1,553 / 14,698,043 | 86 / 549,015 |
| ccloop | `99aa2dec` | 125 / 1,535,141 | 9 / 101,429 | 326 / 3,496,535 | 257 / 505,182 |
| ccmem | `6ebaecfa` | 146 / 1,065,396 | 15 / 183,205 | 198 / 2,034,356 | 8 / 53,760 |
| SyncSkill | `daa4b702` | 46 / 653,795 | 0 / 0 | 129 / 1,267,579 | 10 / 11,982 |

## Reproduction

For each observation, capture `/usr/bin/git -C <repo> ls-tree -rlz <observation-commit>`. Parse the NUL-separated records as `mode kind oid size<TAB>path`. Count one file and add the blob size once per tracked path. Drop non-blobs and mode `120000`. The source extensions are `.ts`, `.tsx`, `.js`, `.jsx`, `.mjs`, `.cjs`, `.mts`, `.cts`, `.sh`, `.sql`, `.css`, and `.html`. Apply the first matching rule in this order:

1. A `fixtures` segment under `tests/` or `web/` is a fixture, irrespective of extension.
2. A `tests` segment or a `.test.` or `.spec.` name is test source when its extension is covered, and a fixture otherwise.
3. Source extensions under `src/`, `bin/`, `hooks/`, `extensions/`, `web/src/`, `scripts/handlers/`, `scripts/lib/`, `scripts/daemon/`, or `scripts/migrations/`, plus `scripts/cli.mjs`, count as runtime source. Scripts under `bin/` count even with no extension.
4. Remaining covered extensions under `scripts/` or `docs/` count as tools. Ignore remaining paths.

These are maintenance-footprint figures. Test helpers that happen to live in fixture directories count as fixture bytes, and neither bucket counts test cases. Runtime bytes are distinct from the shipped bundle, RSS, latency and runtime CPU. Use the same rules before and after a slice and include signed changes for every bucket touched.

## First retirement candidates

| Boundary | What could go away | Proof required |
| --- | --- | --- |
| Orca read path | Repeated global membership/terminal walks for open and history surfaces, repeated per-request parsing and projection. | Actual endpoints and CLI bytes parity, scoped cursor and damage visibility, bounded rows/CPU/peak RSS on inactive-history and highly active cases. V1/full JSON remains a supported entry during migration. |
| Orca execution | Test-only callers of `ControlService.run`/`runProfiled` and the overlapping scheduler bridge. The current entry-point search finds no production callers of these adapters; old run restore and Git lock behavior have separate live consumers. | Map required behaviors to current panel/driver paths first. Freeze `visitOrder`, run paired old-accepted/terminal/handoff/retry fixtures, and prove accounting, landing, preview and locking fidelity before deleting a caller. |
| ccloop | Work proportional to retained usage history on a warm tail read, and repeated whole-file rewrites. | Dual reader qualification, exact-pin revoke proof and required high-water cases. Measure cursor range independently of child process startup and storage durability. |
| ccmem | Foreground diagnostic history SQL writes and repeated write-lock acquisition, after durable owned consumption can reproduce history. | Real lock/epoch, committed receipts, shared-hash order, and observable synchronous context bytes. Hook storage visibility and CLI acknowledgement have separate contracts. |
| SyncSkill | Repeated manifest membership work, duplicate host probes and duplicate hashing within the same operation. | Compare results and application exchanges in an isolated transport harness. Publication still needs separate directory, manifest and link acknowledgement. |

For a duplicate-test proposal, name which production mutation it catches, which surviving test catches the same mutation at the correct boundary, and what setup, process starts and duration the removal saves. Preserve storage/crash, auth/transport and corruption criteria when their failure modes differ. No removal or performance multiplier has been accepted by this measurement.
