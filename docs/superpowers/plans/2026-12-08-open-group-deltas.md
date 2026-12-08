# Plan: open-group deltas (#644 #646e)

Spec: `docs/superpowers/specs/2026-12-08-open-group-deltas-design.md`, reviewed (APPROVE WITH CHANGES, adopted, §9).
Branch: `646e-open-deltas`, off `main`, with the parked `3ec097e0` cherry-picked. Every task ends with
`npm test` exit 0, read from its log file. Every new criterion is seen red under its named mutant, in a
`git clone --local` copy.

## Task 1: the generation and the count state (spec §2.4, §4; criteria 2, 4, 6)

- `src/control/openCursor.ts`: `observeForeignCommits(store)` reads `PRAGMA data_version` inside a transaction, and
  refuses outside one.
- `src/control/terminalCounts.ts`:
  - per-id `terminalKeys`; the rebuild adds `EXISTS groups`;
  - `currentTerminalCounts(store, mode, generation)`, which rebuilds or advances by the journal.
- Tests in `tests/control/openDeltas.test.ts`:
  - a second connection's raw `UPDATE`, `DELETE`, rowid `REPLACE` and unrelated write each move the generation;
  - own commits do not;
  - the observer refuses outside a transaction;
  - rebuild = advance = live oracle over the parked random fixture driven through the journal (canonical-shaped writes
    via `writeGroupBody` and `insertGroupInTransaction`), with turns at random points;
  - a rowid `REPLACE` through a second connection;
  - stale rows from an unaware build: fact `open`, and fact of another kind.
- Mutants:
  - the generation is never incremented;
  - `EXISTS groups` is dropped;
  - the advance leaves the old bucket in;
  - the dirty keys are left out of a rebuild;
  - the fact-kind join is dropped.

## Task 2: wire and delta path (spec §3; criteria 1, 3, 8)

- `controlApi.ts`:
  - a dedicated open-groups query parser (`sinceChangeSeq` and `generation` together, or neither);
  - the snapshot reads the projection state, then `observeForeignCommits`, then the read;
  - the response gains `generation`, `since` (the echo), and `terminalCounts` on resets and non-empty deltas only.
- `controlViews.ts`, `readOpenGroupSummaryScoped`: the reader takes a `{since, generation}` cursor. When the generation
  matches and the journal covers `since`, it returns a delta in either mode. Without a generation, the behaviour is
  unchanged.
- `webProtocol.ts`: the open-groups schema, if one exists. Otherwise the Web client type.
- Tests:
  - delta parity over random canonical command sequences, in both modes;
  - compatibility without a generation;
  - malformed queries refused;
  - after a foreign write, the old cursor gets a reset.
- Mutants:
  - removed ids not sent;
  - the flow filter dropped;
  - the reset forced again.
- Bench (`docs/research/2026-12-08-web-poll-cost-vs-history.mts`): add the unchanged, one-change, archive, reset and
  rebuild arms at 20k with open = 50 and 500. The numbers go into the spec with their command and commit.

## Task 3: Web switch (#646e spec §3/§7, open-deltas spec §5; #646e criteria 5–6, open-deltas criterion 5)

- `web/src/controlApi.ts`: `fetchOpenGroups(cursor)`.
- `web/src/controlState.ts`:
  - an `open-summary` event that applies a delta only when `since` equals the cursor;
  - a reset only at or past the cursor;
  - `terminalCounts` replaced when present;
  - `withoutStale` that never prunes the selected id.
- `App.tsx`: the tick behind the `openRead` constant.
- Terminal surfaces load terminal groups on demand from v2 history. The lookup sites fall back to a by-id read.
- Counts come from open plus `terminalCounts`.
- Tests:
  - jsdom reducer criteria: overlapping ticks, a stale generation, unreadable entries;
  - count equality against the `/summary` counts;
  - Playwright on isolated state.

## Task 4: drill and real panel (criteria 7, 9)

- Extend `docs/research/2026-12-08-membership-default-drill.mjs`: 944fc9a9 archives, unarchives and closes; roll
  forward; counts parity.
- Real compiled panel on an isolated state dir: the generation is stable while idle and under commands, and moves once
  on a raw `sqlite3` write.

## Task 5: release

- Merge to `main` with `--ff-only`, then one `npm run test:full` and one `orca panel install`.
- Push, as authorized this session.
- Update the handoffs.
