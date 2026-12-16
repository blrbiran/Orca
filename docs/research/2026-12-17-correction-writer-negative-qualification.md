# Legacy correction writer qualification

2026-12-17 · Orca run `feedback-writer-proof.AcpHy4jP/run-RfrXoq` · initial Orca base `681c2111a11209150f3cd93d6ee72e8eaf6ceb4d` · Orca HEAD observed before the completed run `81b35ed2fe07742e5ca44578c482285b9e09dcd6` · #694 Slice B / #656.

A row guard on the original correction is insufficient for legacy `save --replaces`. In the guarded arm, the command exited `1` and the original correction stayed active. A separate SQLite connection found the new ordinary memory committed, and the legacy current-run export returned both the original correction and the proposed replacement. This satisfies the counterexample in the reviewed spec and stops this qualification before a full same-store fence or B intake. [Plan](../superpowers/plans/2026-12-17-correction-writer-negative-qualification.md) · [Reviewed disposition](../superpowers/specs/2026-12-17-correction-writer-qualification-design.md#independent-review-disposition)

## Runtime and fixture

- Retained ccmem v1 source `73685e957c8cff09719d6c14d1b5b72762a450eb` (`docs(handoff): record the Orca correction source and legacy writer boundary`), tree `0f863b28783d45b49741ea020d7487873e90d44c`. The archived `scripts/cli.mjs` dispatcher has SHA-256 `fe7cf92817de54df8b434c2e8f4bb057a52196cfebde7d488b7d190dd290047f`. The harness verified that hash and used the same Node flags as `bin/ccmem` and the ccmem correction integration fixture.
- Node `v24.22.3`, SQLite `3.54.1`, Darwin arm64, schema `24`, WAL mode. Each command ran as a separate child with a fresh allowlisted environment and a private HOME, temporary directory, Git config, `CCMEM_DATA_ROOT`, and `CCMEM_CONFIG_PATH`. The synthetic origin resolved to `example.invalid/fixtures/writer-qualification` using local Git config. The sandbox denied network access and persistent writes outside each arm, and protected the supplied config files against writes. The fixture disabled embeddings, dedup reporting and hook service in private config, and set the synthetic store to `mode off` before seeding to suppress opportunistic maintenance and daemon recovery. Each arm left only SQLite files in its data directory and left its HOME empty.
- Each replacement arm started with two active rows scoped to the same synthetic project. Real `orca-correction upsert` seeded correction `m1` with external ref `orca:correction:synthetic-correction` and the `retrieval_only` tag. Real `save` seeded ordinary `m2`. A separate SQLite connection installed a test trigger, where indicated, with `RAISE(ABORT, 'qualification: protected synthetic lifecycle')` for changes to `status`, `decay_status`, or `superseded_by` on `m1`. Each arm used a new store. Fresh read-only SQLite connections checked the committed rows, lineage, cache, trigger and audits, and a separate legacy `export --json --current-for-run` process checked visible IDs and text before and after each attempted write.

## Generic replacement

Every export below exited `0` with empty stderr. Before each attempt, it returned `m1` (“The fixture atlas uses a copper index.”) and `m2` (“The fixture lantern uses an amber lens.”).

| Arm | Command and exit | Committed state | Current-run export |
| --- | --- | --- | --- |
| Eligible correction, unguarded | `save --replaces m1 'The fixture atlas uses a ceramic index.'` → `0` | `m1` superseded by active `m3`; `m2` unchanged. One `memory_replaced` audit links `m1` and `m3`. | `[m2, m3]`; `m3` carries the ceramic-index text. |
| Eligible correction, guarded | Same command → `1` | `m1` and `m2` match their full pre-command rows. Active `m3` committed as an ordinary `user_explicit` memory with empty tags and no supersession pointer. Audit rows and links stayed empty. The stable cache also gained `m3`, with project members `[m3, m2]`. | `[m1, m2, m3]`; both copper-index and ceramic-index text are visible. |
| Unrelated target, guard on `m1` | `save --replaces m2 'The fixture lantern uses a blue lens.'` → `0` | `m1` unchanged; `m2` superseded by active `m3`. One `memory_replaced` audit links `m2` and `m3`. | `[m1, m3]`; `m3` carries the blue-lens text. |

The unguarded and unrelated saves printed `ccmem: saved memory #3 (project fact)` followed by `ccmem: m1 is superseded by m3` and `ccmem: m2 is superseded by m3`, respectively. Both had empty stderr. The guarded save had empty stdout and emitted these two stderr lines.

```text
ccmem: qualification: protected synthetic lifecycle
ccmem: run `ccmem admin diagnose` to check the database, the daemon and the installs (CCMEM_DEBUG=1 shows the stack)
```

## Correction command controls

These six fresh stores exercised the existing transactional v1 correction commands on present keys. All exports exited `0` with empty stderr. Each successful mutation wrote one corresponding correction audit linked to its archived row.

| Command | Unguarded present key | Guarded present key | Unmanaged present key with guard on `m1` |
| --- | --- | --- | --- |
| `orca-correction upsert` with changed content | `0`, `superseded`. `m1` archived, `m2` inserted and exported. | `1`. Only `m1` remains active and exported, with identical full row, cache and audits. | `0`, `superseded`. `m2` archived, `m3` inserted; both `m1` and `m3` exported. |
| `orca-correction withdraw` | `0`, `withdrawn`. `m1` archived, export empty. | `1`. Only `m1` remains active and exported, with identical full row, cache and audits. | `0`, `withdrawn`. `m2` archived; only `m1` exported. |

Both guarded correction calls used normal JSON stdin, produced empty stdout and emitted `ccmem: orca-correction: qualification: protected synthetic lifecycle` on stderr. Unguarded and unrelated correction calls returned JSON and empty stderr.

## Evidence and remaining qualification

The measurement command was `node --no-warnings --experimental-sqlite "$proof/qualify.mjs"`, using the pinned Node executable and an empty inherited environment apart from `PATH` and `LANG`. It exited `0` after asserting three generic replacements and six separate correction controls. The ignored private directory `node_modules/.feedback-writer-proof.AcpHy4jP/` holds the harness, sandbox profile and complete `qualification-03.log`. In `run-RfrXoq/`, each arm has `commands.jsonl` with command, stdin, stdout, stderr and exit status, `isolation.json`, and `before.json` and `after.json` with SQLite and real CLI evidence. The first setup attempt stopped before database creation because the harness sandbox blocked Git’s `/dev/null` open. The second stopped after the first unguarded control because the harness incorrectly rejected SQLite's private `-wal` and `-shm` files. The completed run allowed the standard device and verified the SQLite sidecar types and `0600` modes.

The full matrix remains open. It includes reserved vacant and ambiguous keys, insertion after archival, key and project scope controls, predecessor or merge-source restoration via `revert`, held-open handles and writer locks during fence installation, real scheduled maintenance and unrelated work under maintenance, retention and repair routes, authorized transitions and failure recovery, frozen packs, real rollback, and performance and query plans. This run ended at the partial effect. B intake, production cutover and #656 context-history qualification remain separate.
