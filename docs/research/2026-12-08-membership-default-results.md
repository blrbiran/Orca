# Membership index default on: rollback drill results (#644 A0')

#644 · 2026-12-08 · Orca session `35a11b41`. Ruling: master spec §9.7 addendum 5, item 1. Design and disposition: master
spec §9.9. Drill: `docs/research/2026-12-08-membership-default-drill.mjs` (plain JavaScript over two compiled `dist/`
trees, so the same file runs in the Linux VM with only that VM's `node`).

- **Rollback build:** the deployed release `~/.orca/panel/releases/944fc9a9cde8-2026-12-07T00-24-13-411Z`
  (`build-info.json` commit `944fc9a9`, clean; schema 28, the same as the candidate). It predates the setting and the
  pump turn (`9562c2cd`), so it never writes the projection; its GC already classifies the projection as derived.
- **Candidate:** a `git clone --local` of `main` `3fdd8b35` with this patch applied, compiled with
  `tsc -p tsconfig.build.json`.

```sh
<node> --no-warnings docs/research/2026-12-08-membership-default-drill.mjs <rollback root> <candidate root>
```

| Arm | Node | Store on | Exit |
|---|---|---|---|
| macOS arm64, the deployed service's node (`/usr/local/bin/node`) | v24.13.0, SQLite 3.50.4 | APFS temporary directory | 0 |
| macOS arm64, nvm | v24.22.3 | APFS temporary directory | 0 |
| Linux arm64, OrbStack VM `orca-linux-smoke-20261012` (Ubuntu noble) | v24.21.0 | VM-native btrfs (`$HOME/omd-run.*`) | 0 |
| same VM | v22.23.4 (the archive verified in `2026-12-05-membership-linux-rehearsal.md`) | VM-native btrfs | 0 |

Every arm printed the same three steps:

1. `candidate-installed`: with no settings row, the setting reads as on; the pump's own turn installs (`pending`) and
   reaches `ready` in 2 turns; the indexed open, recovery and overview reads equal the live ones; the six read-path
   partial indexes exist.
2. `rollback-wrote`: the rollback build opens the store writable (`integrity_check` ok), creates a group through its
   compiled command, archives another through its real panel socket and CLI, and inserts a `runs` row with the body
   `not json`, which it then updates (the candidate's partial indexes accept both). Its GC dry run plans exactly the aged
   archived group's artifact and holds the live one: the projection holds nothing. Both writes are in the dirty set.
3. `candidate-repaired`: the candidate reopens the store, repairs in 1 turn to `dirty: 0`, and the indexed reads again
   equal the live ones, the rollback build's two writes included.

The Linux arms ran the macOS-compiled JavaScript from the shared mount against a store on the VM's own disk. That
exercises Linux SQLite building the indexes and the backfill, not a Linux packaging pipeline, and is not power-loss
evidence.

**Criteria and their mutation.** `tests/panel/membershipIndexPump.test.ts` (absent reads on, and no settings row is
written to make it so) and `tests/panel/membershipIndexRoute.test.ts` (a real boot with the setting absent prepares the
indexed read). Mutant `membershipIndex !== false` → `=== true` in a local clone: exactly those two tests red, and the
drill red at `absent setting reads as on`. Source restored and the diff checked identical.

**Residual, measured:** the rollback build's settings schema is strict and predates the field. Any stored
`membershipIndex` (true or false) makes its `readOrchestrationSettings` throw `recovery-blocked:orchestration-settings-invalid`
(probe on `/usr/local/bin/node`). With the default on, nothing writes the field unless a person runs
`orca orchestration set --membership-index …`. So rolling back to 944fc9a9 needs no setting change. Do not set the
field while a build older than `9562c2cd` is the rollback target. After the next release the rollback target knows the
field and the residual is gone.
