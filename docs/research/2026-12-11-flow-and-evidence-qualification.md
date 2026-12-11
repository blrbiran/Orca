# #644 Flow and evidence qualification

2026-12-11 · Orca session `f0c32a3b` · macOS arm64. The old Orca tree was `e5da8e935ae8a00c1c79edee367e4c81b6632293`, and the landed S14-1 product tree was `ef63717dbf06d2c787eed3b173d0f8c851ad9686`. The paired ccloop CLI was built from `f49f748d30ed08a5ea8f2d158834a354f2b4bdb5` with Node 22.23.4 and npm 10.9.9. The measurements used Node 24.22.3, private fixtures and fake providers. No production state was read or changed.

## Flow integration

Both the frozen combination candidate and the tree reached by fast-forwarding `main` passed `node scripts/check-imports.mjs` and `TMPDIR=/tmp ORCA_CCLOOP_BIN=<canonical pin build>/dist/cli.js npm test -- --base e5da8e93 --maxWorkers=3 --reporter=dot`. The gate's own exit was 0 on both, with 366 passed, one skipped (`heldEffectChains.test.ts`, three open-mark combinations criterion) and ten files deferred. Imports matched the baseline (18 cycles / 96 files / 173 edges and three boundary violations). A targeted exact-pin run of `flowCatalogueCommands`, `scheduledFlowFire`, `schedulePass`, `scheduleCrash`, `flowCatalogueDemand`, `flowRunE2E`, and `roleLessWorkStep` passed 62/62. A first paired run exposed the mistaken fixture expectation of Codex. The pinned capabilities response sorts `claude` before `codex`, so the criterion checks Claude from the archived child plan.

Fifteen separate clone mutations failed on behavioral assertions. These restored eager pump reads, read with no declared roles, read for named work, discarded the current default, duplicated opens, duplicated the outage log, failed to reset the outage, bypassed the pool run lane, opened while paused, allowed post-commit catalogue exceptions to escape, inherited the caller's lane on the pump, attempted catalogue selection before an existing sibling could settle, repeated scheduled crash reporting, left an enacted `done` run closed, and bypassed the command-ID queue. The mutation clone's unstaged and staged diffs were both zero bytes after restoration. The driver-wake interleaving test exercises the real orchestration pump with a controlled wake callback and the caller's live async context. It does not assert a natural race frequency in an actual driver.

## Empty-pump measurement

For each sample use a fresh private root with `home`, `tmp` and `xdg` subdirectories. `baseline` and `landed` are isolated checkouts of the revisions above, with the same Node dependencies. Use the same absolute ccloop CLI and the same trace script for both arms.

```sh
/usr/bin/env -i PATH="$node_bin:/usr/bin:/bin" HOME="$root/home" TMPDIR="$root/tmp" \
  XDG_CONFIG_HOME="$root/xdg" ORCA_CCLOOP_BIN="$pin" R13_CONTROL_TRACE="$root/control.jsonl" \
  NODE_OPTIONS="--require=$research/2026-12-10-control-rpc-trace.cjs" \
  /usr/bin/time -l "$node_bin/node" --import "$checkout/node_modules/tsx/dist/loader.mjs" \
  "$research/2026-12-11-flow-idle-pump.mts" "$root" "$checkout" "$pin"
```

Twelve completed pump turns per arm, 3 pairs in order baseline/landed, landed/baseline, baseline/landed. First/last load-one-minute 8.90/9.12. Use the probe's per-process nearest-rank p50 and p95, shown as ranges across the three repetitions. `/usr/bin/time` includes the Node loader, bootstrap and shutdown, and records user/system seconds and maximum RSS for the measurement command. The RSS is not a steady-state memory measurement.

| Arm | Capabilities subprocesses | Pump p50 (ms) | Pump p95 (ms) | User / sys (s) | Peak RSS (bytes) |
|---|---:|---:|---:|---:|---:|
| Baseline | 36 / 36 turns | 95.09–103.41 | 105.77–132.88 | 2.65–2.99 / 0.55–0.73 | 235,077,632–244,039,680 |
| Landed | 0 / 36 turns | 1.18–1.34 | 7.60–8.35 | 1.43–1.69 / 0.31–0.45 | 241,270,784–251,461,632 |

The reduction is specific to empty manual turns. Peak RSS did not fall in this sample, and the runs are too short to infer a production memory effect. Active, waiting and burst-completion workloads need their own repeated measurements.

## Evidence opportunities

Create a disposable `git clone --local` of the landed product tree with the basename `evidence-clone`. Run `python3 -I $research/2026-12-11-instrument-evidence-brackets.py "$clone"` once, then from the clone run:

```sh
TMPDIR=/tmp ORCA_CCLOOP_BIN="$pin" ORCA_EVIDENCE_QUALIFICATION="$private_trace" \
  ./node_modules/.bin/vitest run tests/flow/flowRunE2E.test.ts --maxWorkers=1 --reporter=dot
```

The executable fixture passed 1/1. The probe surrounds the ordered list at each actual consumption point and counts the responses inside it. It checks canonical byte equality of the full request envelope and, for task-result, the manifest ref. Logs contain counts, match flags, byte sizes and timings only. Each list was completed, and each read inside its list used the exact same authority. The sequential waits measured below include the current subprocesses, validation and archive writes. They are a baseline for a future paired experiment.

| Ready lists | List sizes | Item reads | Unique within each list | Largest sum of old encoded stdout |
|---|---|---:|---:|---:|
| Ordinary `collectInto` | 0 × 4, 1 × 5, 4 × 1, 21 × 1 | 30 | 26 | 36,341 B |
| Task-result manifest members | 2, 3, 3 | 8 | 8 | 2,216 B |

The manifest's own three reads are outside its member counts. The two non-singleton ordinary lists occupied 534.55 ms and 2,720.32 ms of their respective observed brackets. They already know all refs and require no coalescing across a time window. They still depend on per-item verification and archive admission. Repeated refs are observations, not permission to skip revalidation. No shortened latency was measured for a batch or session. The trace establishes the two opportunities used by the reviewed design.

## Isolated package pin reversal

In an Orca local clone based on the landed product plus its checkpoint, use Node 22.23.4/npm 10.9.9. Use the two tracked package files at the clone's commit for A, the historical pair `ab8196d6` for B, and restore A's exact bytes for the final leg. The history pair differs by ccloop pin/package metadata and root lockfile license metadata. For each leg run `npm ci --offline`, assert the installed ccloop's `dist/build-info.json` commit equals the package pin, and run `node scripts/verify-ccloop-pin.mjs` with the override unset inside the helper. Build Web once with `npm run build --workspace web` before the first gate. The clone has ordinary installed packages, no source-build override for these tests and no links back to the live panel.

The exact pin sequence was `f49f748d30ed08a5ea8f2d158834a354f2b4bdb5` → `1c429d64efa95ab5c7b1604a3f78f398142d7` → `f49f748d30ed08a5ea8f2d158834a354f2b4bdb5`. All three default-resolution legs passed 3/3 and exited 0. The helper exercises `orca agent init/show` and the isolated panel's explicit-off and ordinary package-backed boot. `git diff --exit-code` confirmed exact package file restoration. This qualifies package installation and default binary selection on reversal. The deployed artifact pointer, running/loaded supervisor identity, old live runs and drain behavior were outside the drill.

## Scoped reader peer bench (2026-12-11, session `ee3ad0ac`)

Same exact ccloop build `8f520378e0f294c2e4adaec389b2ad2537c09051`, Node 22.23.4, one private fixture with 21 synthetic members. The unary arm launches one `control read-evidence` per member; the scoped arm uses the new `control evidence-reader` session with 8-member batches. Alternating order, seven pairs per size, p50 shown; every reply was compared byte-for-byte with the expected unary object before timing was recorded.

Command (from the ccloop checkout that built the peer):

```sh
S14_SCRATCH=<private-root> node --import ./node_modules/tsx/dist/loader.mjs \
  <private>/peer-bench.mjs <ccloop-checkout> 8f520378e0f294c2e4adaec389b2ad2537c09051
```

| Members | Unary p50 | Scoped p50 | Launches unary → scoped |
|---:|---:|---:|---:|
| 4 | 411.14 ms | 102.35 ms | 4 → 1 |
| 21 | 2,228.14 ms | 332.14 ms | 21 → 3 |

This is the report-scoped read cost only: process launch, frame I/O, per-item file checks and JSON encoding/decoding. It excludes Orca's archive write, Flow accounting and provider work, so it is not a whole-Flow multiplier. The harness is at `/private/tmp/orca-s14-mutation.QMfbyz/peer-bench.mjs`; the numbers are a peer bench, not a production reading.
