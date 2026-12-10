# #644 qualification notes: ccloop collect and the ccmem legacy writer

2026-12-10 · Orca session `940dc1de` · Orca base `32a2187a`.

## ccloop: do not change the writer or add a suffix index on this evidence

`collectExecution` filters `readUsageEvents(...).events` after a full private read, JSON decode and strict validation. For a complete ordinary loop, the worker writes at most plan, execute, verify and (if configured) setup observations per attempt, then one mechanical handoff observation. Thus three complete attempts with setup yield 13 events. The continuation runs under a new source directory. Recovery paths and unbounded-at-the-schema attempt counts are distinct; 13 is a workload arm, not a hard limit.

Existing qualifier `docs/research/2026-12-04-ccloop-collect-baseline.mjs`, with only `const count = 10000;` replaced by `const count = Number(process.argv[4]);` and the three cursor literals `9990` replaced by `count - 1` in an isolated copy. Command per arm: `node <copy>.mjs <f49f748 pin-built realpath>/dist/cli.js 15 <13|10000>`. Build `f49f748d30ed08a5ea8f2d158834a354f2b4bdb5`, Node 22.23.4, Darwin arm64; interval load1 12.54 to 11.37. Samples alternate first and last-event cursor, excluding two warm-ups. CLI responses matched the exact expected suffix; no daemon, acceptance, liveness, or seal proof. Milliseconds are wall clock including process startup.

| Events stored | Input bytes | Cursor | Output bytes | p50 ms | p95 ms |
|---:|---:|---:|---:|---:|---:|
| 13 | 4,454 | 0 | 3,058 | 107.85 | 156.03 |
| 13 | 4,454 | 12 | 299 | 107.51 | 123.54 |
| 10,000 | 3,473,509 | 0 | 2,445,585 | 196.57 | 233.15 |
| 10,000 | 3,473,509 | 9,999 | 311 | 169.82 | 190.93 |

No production duration, event distribution, provider cost, or read-only session transport was measured. The current read path must reject a malformed prefix and observation map even at a near-tail cursor. An indexed/unchecked suffix cannot be swapped under that contract. Do not pay for a second durable representation merely to avoid parsing the typical short ledger. Reopen when a named real workload shows large histories or cold control-process cadence as a material bottleneck; measure provider/process/validation costs separately before choosing machinery. No repin needed for this probe.

## ccmem: SQL witness passes one part of the gate; production activation stays off

`TMPDIR=<private empty root> /usr/local/bin/node --no-warnings docs/research/2026-12-05-ccmem-legacy-history-probe.mjs <legacy clone> <current tree>` on legacy `6ebaecfa70e9a0dc337e5652d3ba1e51d24393f2`, current `bf673551b763489efa8e1411d4b490622a9d3dea`, Node 24.13.0: the real legacy SessionStart was seen to append one history row without changing the current daemon lock/epoch. No real storage or launchd calls.

The follow-on disposable bridge witness, `TMPDIR=<private empty root> /usr/local/bin/node --no-warnings docs/research/2026-12-10-ccmem-legacy-history-view-probe.mjs <legacy clone> <current tree>`, calls the positive-control probe and opens two connections to its private fixture. The checked-in script was replayed with the same build pair and exited 0. An existing old immediate write transaction blocked acquisition of the fence; after it rolled back, atomically renaming the two physical history tables and putting read-only views at their old names caused both previously prepared DELETEs and a fresh legacy SessionStart history write to be refused. The hook still returned its context notice and the synthetic log and snapshot rows were unchanged. Undoing the DDL on the same DB restored a legacy SessionStart history write. These are selected SQL witnesses, not a fully qualified migration, immutable store compatibility guarantee, or production A→B→A drill.

Independent analysis identified two gaps that must remain named. (1) Old managed or unmanaged admin entry points can affect the loaded job / actual process outside SQLite. A view, a schema stamp, or a new epoch cannot fence those effects. (2) Across sessions sharing a new hash, `written` then `matched` produces two hits, but `matched` then `written` produces one. Ordering only within a session cannot reproduce both; intake must define a durable ordering for conflicting histories, including admission close and rollback with delayed producers. The earlier writer-exclusion design's remaining positive controls, legacy entry census, supervisor fence and crash matrix must all pass before accepting any message. No production code, root, schema, hook, release state, or daemon was changed by this qualification.

## SyncSkill: exact receiver bytes can reopen a synthetic root after A → B → A

`TMPDIR=<private empty root> node docs/research/2026-12-10-syncskill-receiver-local-rollback.mjs <A>/sync_receiver.mjs <B>/sync_receiver.mjs` (Node 24.22.3, exit 0). Use the bytes of `src/receiver/sync_receiver.mjs` from `de734b27c1fbd9b1ab41767ec246100d7d4006fd` (A) and `088184d551e63eb08a81ab1cc18b2fb7e4d6c94d` (B), which the release build copies unchanged. They have different SHA-256 values. The witness executes the activated receiver after each local atomic rename, B writes a schema-v1 manifest, and restored A reads it with the manifest and synthetic skill bytes unchanged. It does not exercise SSH, the deployed controller's automatic receiver replacement, or the remote interruption path; a paired live-host drill and the retained compatible controller are still required for a production rollback claim. The first witness erroneously compared the scan's clock-bearing embedded manifest; the corrected probe compares the stable scan fields and separately checks the persisted manifest's exact bytes.
