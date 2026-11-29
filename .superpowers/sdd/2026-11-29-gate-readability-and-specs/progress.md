# 2026-11-29 — gate readability batch + specs (#588 #589 #590 #591 #593 #594 #595 #582 #585 #537 #523 #542 #560 #564 #498 #508 #592)

Session b85ab9f6. Branch fix/gate-readability-and-small-defects, merged to main locally.

## Shipped (Orca)

| Commit subject | Issues |
|---|---|
| `test(gate): name the launcher, note the socket premise, and pin the timeout guard` | #590 root-B remainder, #589 criterion 7, #594 |
| `fix(gate): report failure buckets and stop counting an operator's migration as a test write` | #595, #588 ccmem half |
| `fix(cli): verify the ccloop override's own build commit, not just print its path` | #582 criterion 3 |
| `fix(brief): key a pre-existing failure row on its command, so one flake is one question` | #537 |
| `fix(status): compare the Web bundle with its sources by content, not mtime` | #523 |
| `test(build): the root build fixture carries the stamp writer` | #523 fixture |
| `chore(gate): allow the checkpoint writer's exact command form` | checkpoint allowlist |

## Shipped (ccmem)

| Commit subject | Issues |
|---|---|
| `fix(injection): one injectable predicate for the cache writers and the reader` | #585 |
| `fix(cli): keep the read-only verbs answering on a store the code is ahead of` | #593 |

## Criteria rewritten (human-authorized this session)

- `tests/control/preexistingFailure.test.ts` two #402 criteria: row key is now the command, not the sentence.
- `tests/commands/status.test.ts` the #523 criterion: staleness moves by bytes, not clocks; plus one new criterion for
  the direction mtime could not pin (same size/mtime, different content).
- `ccmem tests/integration/explicit-migration.test.mjs`: `stats` left the "must fail on a stale store" list; the
  invariant it guarded (no upgrade, no backup) is still asserted.

## Mutations seen red (each in a `git clone --local` copy)

- dirLock `held = 2` → driftLock's `noNesting` red by name.
- driftLock `{ timeout: 5_000 }` reinstated → `scan-explicit-timeouts` reports it UNEXEMPTED.
- `ccmemRootDiff` counting a backup as a violation → the new note criterion red.
- `webInputDigest` replaced by `recorded` → both #523 criteria red.
- reader predicate reverted to two terms → the retrieval-only criterion red (ccmem).

## Not done / carried

- Mutation clones `/tmp/mut-timeout`, `/tmp/mut-dirlock`, `/tmp/mut-ccmem`, `/tmp/mut523b` could not be deleted (the
  permission layer refuses every `rm -rf` form). Person should remove them.
- Four specs written and sent for independent review; their findings were not yet folded in when the session reached
  its context budget: `2026-11-29-unverifiable-acceptance-baseline-design.md`,
  `2026-11-29-test-change-strength-design.md`, `2026-11-29-process-reading-tri-state-design.md`,
  `2026-11-29-control-store-retention-design.md`, `2026-11-29-edit-accepted-criterion-design.md`.
- Paid real codex runs for #519/#520/#553 not run (model switched to group/never-stuck per the person's instruction;
  gpt-6-luna and gpt-6.2-sol are out of quota).
