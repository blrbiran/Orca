# Read views degrade per item (2026-12-19)

Status: approved rule, implemented on branch `fix/read-degrade-20261219` (base `main` at `aa3484e27`).
Tags: #723 follow-up, read-degrade.

## Rule

Human-approved design rule (2026-12-19): **reads never refuse an existing state; only decisions refuse.** An integrity
problem found while building a read view is reported on the item it belongs to, and the view still renders. Scheduling
and settlement decisions keep refusing on the same conditions as before. #723 already applied this to missing evidence
(`archive.ts` `evidenceRowState`/`resolveEvidence` stays the one evidence verdict); this change applies it to run records
and to `group show` of a group that is still clarifying.

## Observed failures (live panel, group `a3-20261120`: archived, never split)

1. `orca run show run-e6b9364a-… --json` answered 423 `recovery-blocked:run-requirement-agent:run-9de57f34-…`. The run
   asked for is a different one. `runViews` built every run of the group and threw on the first run that failed its
   identity checks, so one run's record refused every run read of the group (entry and evidence). Both requirement calls
   of this group ran on `claude`; the requirement's slot is now `codex` and `priorAgentSlots` is empty (the slot was
   re-frozen before #604 recorded replaced slots), so both fail the agent-slot check. Whether that check should accept
   such pre-#604 history is a separate question; this change makes the failure visible per run instead of fatal.
2. `orca group show a3-20261120 --json` answered 422 `requirement-not-split` (N1 DR25: the group view reads a plan). A
   clarifying group is a legitimate state; "show me this group" should answer.

## Design

### D1. One per-run verdict, in `runViews`

`runViews` returns `{ runs, unreadable }`. For each run row it either builds the run's view or records an
`UnreadableRun` (`runId`, `workItemId`, `taskId`, `reason`). A run is unreadable when

- its body does not decode (the #348 rule, `runDecode`, unchanged), or
- building its view throws `ControlError("recovery-blocked", detail)` — the per-run identity and consistency checks
  (`run-identity`, `run-state`, `run-requirement-agent`, `run-work-identity`, `run-usage-settlement`, …). The reason is
  that detail, so the code is the one the 423 used to carry.

Any other error (not `recovery-blocked`, e.g. a store failure) still propagates. The checks themselves are unchanged and
stay where they are; only their consequence for a read changes. There is no second integrity rule: the group view, the
task view, the run entry and the evidence read all take the verdict from this one function.

`runViews` takes an optional `only` run id. Reading one run builds and checks that run alone (plus the group-level rows
the builder already reads once per group). The previous run-entry read built the whole group view for a split group and
every run of a clarifying group.

### D2. Consumers

- **Group view** (`GET groups/:id`): `unreadableRuns` is `runViews(...).unreadable` (it was the decode-only list). A task's
  `unreadableRuns` is the same list filtered by task. A run that fails its checks is left out of `runs` and named there,
  exactly as an undecodable run already was; Web (`UnreadableRuns.tsx`) and CLI (`unreadableRunLines`) render it as is.
- **Handoff requests in the group view**: a `settled-failed` request whose run is already named unreadable is listed by
  its own identity checks; its run's settlement is not judged a second time there (the run's reason already names it).
  `groupStopState` (a decision input) still refuses `handoff-manual-settlement-invalid` unchanged.
- **Run entry** (`GET runs/:runId`, `orca run show`): `{ schema: "orca-run-entry-v1", groupId, run }` for a readable run;
  `{ schema: "orca-run-entry-v1", groupId, unreadable: { runId, workItemId, taskId, reason } }` for an unreadable one,
  status 200. The previous `run-unreadable:<id>` 423 is gone. A readable run's entry is validated with `runViewSchema`
  (it used to be validated as part of the whole group view).
- **Evidence manifest** (`GET runs/:runId/evidence`): checks only the run asked for. That run's own integrity failure
  still refuses the manifest with its reason (the manifest is derived from the run record; serving it would vouch for a
  record the view could not); a sibling's never does.
- **`orca run show`** of an unreadable run: exit 0; `--json` body `{ schema: "orca-run-show-v1", groupId, unreadable,
  activity }` (no `run`, no `evidence`: the evidence is not read); text prints `run <id> (task …) is unreadable:
  <reason>` and `evidence: not listed (the run is unreadable)`.
- **`orca group show` of a clarifying group** (never split; archived or not): the CLI reads `groups/:id`; on
  `requirement-not-split` it reads `groups/:id/requirement` and answers that body (`orca-requirement-view-v1`), exit 0.
  Its group state is at `.body.summary`, the same place as in the full group view. Text: a lead line saying the group is
  still clarifying (no plan or task view), then the `requirement show` text. The old `next` hook for
  `requirement-not-split` is removed (no longer reachable). The panel route is unchanged: the Web already reads the
  requirement view for a clarifying group (`App.tsx`), and plan readers used by decisions keep refusing (DR6/DR25).

### Out of scope, recorded

- `group brief`'s `unreadableRuns` stays decode-only (`readUnreadableRuns`). Running every run's view checks would add
  the full run-view cost to the polled brief (#730 budget). Integrity failures are named by `group show`, `task show`
  and `run show`.
- The requirement view (and so `group show` of a clarifying group) does not list unreadable requirement calls; its
  rounds list every call by id, and `run show <id>` names the problem.
- `run results` of an unreadable run keeps refusing (`task-result-identity-invalid`); group results skip it as they
  already skipped undecodable runs.

## Invariants

- I1. Decisions refuse on the same conditions as before: no write or scheduling path reads `runViews`,
  `readControlGroup`, `readRunEntry` or `readRunEvidence` (checked by `grep`: only GET routes and `taskResults.ts`).
- I2. Reading one run checks only that run: a sibling's failed check changes neither its entry nor its evidence.
- I3. An integrity failure is visible with its code: on the group (`unreadableRuns`), on its task, and on the run entry.
- I4. A readable split-group run's entry equals the group view's entry byte for byte.
- I5. A non-`recovery-blocked` error still fails the read.

## JSON contract changes

- `GET runs/:runId`: new 200 shape `{ schema, groupId, unreadable: { runId, workItemId, taskId, reason } }` (no `run`);
  the 423 `run-unreadable:<id>` and the 423 for a sibling's failure are gone.
- `GET runs/:runId/evidence`: no longer refuses for a sibling run's failure.
- `GET groups/:id`: a run failing its identity checks moves from a whole-view 423 to `unreadableRuns` (group and task).
- `orca run show --json`: for an unreadable run, `body.unreadable` instead of `body.run`, and no `body.evidence`; exit 0.
- `orca group show <clarifying> [--json]`: exit 0 (was 2) with the `orca-requirement-view-v1` body; `body.next` no
  longer appears for that case.

## Verification record (2026-12-19)

- Gate: `TMPDIR=/tmp ORCA_CCLOOP_BIN=/private/tmp/orca-pin-ccloop-1218/dist/cli.js npm test -- --base main` at `0ca38991f`:
  exit 0, 191 files / 1680 tests passed, 0 skipped, 68 deferred to `test:full`. `artifactDataMissing`,
  `settleUnknownUsage`, `driverReconcile` and `workerLostE2E` (changed, slow) were also run by name: 4 files / 101 passed.
- Mutations (in a `git clone --local` copy; each restored to 0 bytes of `git diff`/`git diff --cached`), all red: drop
  `only`; rethrow `recovery-blocked` in `runViews`; task view on the decode-only list; run show always reads evidence;
  compose always sets `evidence`; text prints the compact run instead of the unreadable line; group show without the
  `requirement-not-split` fallback; group show falling back on any refusal; group show formatting the requirement view as
  a group view; the handoff view re-judging an unreadable run's settlement; `validAccounting` refusing a settled legacy
  remainder (caught by the strengthened "group reads, nothing unreadable" criteria).
- Live data (scratch copy of the panel store, branch code): both requirement calls of `a3-20261120` now answer their own
  entry `unreadable: run-requirement-agent:<own id>`; neither names the other.

## Failing observations (before the change)

- `readRunEntry` of a healthy run whose sibling fails `run-requirement-agent` throws that sibling's code.
- `readControlGroup` of a split group with one run failing `run-identity` throws for the whole group.
- `orca group show <clarifying>` exits 2 with `requirement-not-split`.
