# A run's memory bundle carries task knowledge, not session manners (#700) — rev2: project scope only, in Orca

2026-12-19 · Orca session `c918ac51` · tester #700 (with #699, #696). Base: ccmem main after
`fix(admin): repair-legacy-schema follows the latest migration instead of a pinned version`; Orca main after
`chore(checkpoint): orca-dev-c918ac51, …`. Human ruling (same session): 「都按你的建议走」 — "#700: write a spec first,
evaluate offline with the existing labels, no paid run needed" (a paid re-judge was then authorised as "必要的付费真跑").

## 1. What the measurement says

The private bundle `~/.claude/ccmem-eval/orca-run-20261218` (42 real cases, two seeds of model labels, rubric
`22b7ba74…`) compares Orca's default run bundle (arm A, `orca-run-memory-v1` ranked in Orca by pinned, trust, recency,
id under 1,200 tokens) with goal recall (arm B, `orca-task-memory-v1`, `selectTaskRecall … forRun`, ≤ 6 rows).

| cases | arm | rows/case | relevant/case | precision |
|---|---|---|---|---|
| 17 confirmed Orca goals | A | 15.0 | 2.76 | 0.18 |
| | B | 5.4 | 0.53 | 0.10 |
| | B, project scope only | 0.0 | 0.00 | — |
| 25 other real prompts | A | 12.8 | 1.84 | 0.14 |
| | B | 2.8 | 1.32 | 0.47 |
| | B, project scope only | 1.2 | 0.52 | 0.45 |

(Majority label over the two seeds; computed in session `c918ac51` from `replay.jsonl` + `labels.jsonl`.)

Arm A is **the same rows for every task of a project** (5 distinct sets over 42 cases): the most-trusted global rules,
which are rules about working *with this person in an interactive session* — "reply in Chinese", "structure reports
like this", "how to delegate to subagents", "verify a subagent's claims", "wait before touching a shared worktree".
Of the 47 rows the judge called relevant for the 17 Orca goals, 16 are "reply in Chinese" and 7 "structure reports";
the judge's rubric asks about "an agent answering this prompt", so it pictures a person-facing agent. An Orca worker
is not one: its output is a commit and a machine-read handoff, and Orca's own policy says the development rules do not
govern dispatched work (AGENTS.md preamble).

## 2. If this had been designed from the start

A run bundle answers one question: *what does someone working on this task in this repository need to know that the
repository does not already tell them?* That is knowledge **about the target project** (its gotchas, conventions,
earlier decisions, corrections Orca recorded for it), selected **by the task**. It is not the person's preferences for
how an assistant talks to them — those belong to the person's own sessions, where the hook already delivers them.

So the design removes two things rather than tuning them:

- the query-independent ranking (the same 15 rows for every task cannot be "about the task");
- global rows in a run bundle (the audience is wrong; the target repository's own AGENTS.md/CLAUDE.md and Orca's task
  contract are where a worker's coding rules live).

## 3. Design

R1. **One path.** Orca always asks ccmem for goal recall (`ccmem export --json --current-for-run --query-stdin`). The
trust-ordered `orca-run-memory-v1` selection in `src/memory/bundle.ts`, its parser path and the
`ORCA_CCMEM_TASK_RECALL` switch are removed. ccmem keeps answering `--current-for-run` without a query for older Orca
builds until those are gone (version negotiation as in the 2026-12-15 policy spec); Orca stops using it.

R2. **Project knowledge only.** `selectApplicableMemories(…, forRun: true)` admits a row only when it is the target
project's (`scope = 'project' AND project_key = <the run's project>`) or carries the `orca-correction` tag (a
correction Orca recorded is always the run's business). The interactive (TUI) path is unchanged.

R3. **No padding.** An empty selection is an empty bundle (the run records `memory: none`), never a fallback to another
list. Unavailable stays unavailable (existing).

R4. **The judge pictures the actual consumer.** For cases whose origin is `orca-goal`, the eval rubric says: "an
autonomous coding agent that executes this task in the named repository without talking to anyone; its output is a
commit and a short machine-read handoff." The interactive rubric stays for other origins. Each rubric has its own
sha256, so cached labels are never mixed.

## 4. Evidence required before merging (failing observations first)

E1. Re-judge the 17 `orca-goal` cases' A ∪ B rows under the R4 rubric (two seeds, `maxCostUsd` 10). Expected: the
"reply in Chinese"/"report format"/"delegation" rows flip to irrelevant; if instead A keeps ≥ 1.5 relevant rows per case
under the worker rubric, R2 is wrong and this spec stops.

E2. Unit/integration: a global rule that lexically matches the goal is not exported for a run (mutation: drop the scope
clause → it is exported); a project row and an `orca-correction` global row are; an empty selection gives an empty
bundle, not the old list (mutation: fall back → red).

E3. Orca: `produceMemoryBundle` always sends the goal; the old branch and env switch are gone (grep), and the bundle of
a goal with no project memory is `null` with no error.

## 5. What this does not do

- No new ranking, embedding arm, RRF/MMR, or global-rule classifier (a classifier of "interaction vs coding" rules would
  be a second judgement on every row; the scope already carries the distinction this needs).
- No change to the TUI hook, the stable section, or #701 delivery.
- The 80-case bar of the eval report (#696) still applies to *switching ranking*; this change removes an audience, and
  E1 is its evidence.
- Cost: none at run time (one lexical read instead of a full export plus an Orca-side sort; the full export of 20,541
  rows is no longer parsed on every run start).

## 6. Rev2 after independent review (same session) — what is actually built

The review recomputed §1 exactly and found:

- **B1** today every Orca target's project key (`path:b470…` a3-scratch, `path:576e…` orca-web, `path:7675…` orca-dogfood)
  has **0** active project memories and there are **0** `orca-correction` rows, so R2 makes every current run bundle empty.
  The key itself resolves correctly (the driver passes `cwd: targetRepo`, the registered path).
- **B2** besides the person-facing rows, the judge also credited generic agent discipline ("verify each status claim",
  "stay autonomous on reversible matters") that may suit a worker too.
- **S2** R1 swaps Orca's default selector for lexical goal recall, which the 2026-12-15 policy spec's cutover clause
  reserves for scale and quality evidence; R2 alone is not a ranking change.
- **S3** corrections Orca exports are already project-scope rows (`src/memory/correctionExport.ts`), so the
  `orca-correction` clause is a second statement of the same rule.

Decisions (rev2 replaces R1–R4 and §4):

D1. **Only R2 is built, in Orca.** `memoryBundleOf` admits only `scope: "project"` rows (the target repository's — ccmem
already restricts project rows to the run's key). One line, one place, both the default and the opt-in goal-recall path
pass through it. R1 (selector change), R4 (judge rubric) and the ccmem change are not built; ranking stays as the
2026-12-15 spec governs it.

D2. **An empty bundle is the accepted product result today.** For a target with no project knowledge the bundle is
`null` (no error, `memory: none`): the old content was the same 15 global rows for every task (precision 0.18, the
"relevant" share inflated by "reply in Chinese" and report-format rules a worker must not follow). Nothing task-specific
is lost.

D3. **Where a worker's generic discipline lives.** Rules like "verify a claim against the state it describes" belong in the
task contract / ccloop prompt that every run gets deterministically (they already require verification evidence), not
in a retrieval that happens to surface them. Not changed here.

D4. **Where project knowledge comes from.** Orca's recorded corrections (project scope, `orca-correction`) and the
person's own sessions in that repository. Dispatched phases do not write ccmem (codex runs without hooks; `orca status`
says so), so a repository Orca alone works on accumulates only corrections. That is the honest scope of run memory.

D5. **No paid re-judge (E1 dropped).** Whatever the worker rubric says about generic global rows, D3 places them
elsewhere; the re-judge could not change D1.

E2'. Tests: a global row that would rank first is not in the bundle (mutation: drop the scope filter → it is); a
project row is; only global rows → `bundle: null`, no error.

## Correction (2026-12-19, Orca session `cacc0708`)

D2's "memory: none" was not implemented: an empty selection was stored as an absent `drive.memory`, the same as "ccmem
not configured" (tester #748). `2026-12-19-run-memory-state-design.md` (rev2) makes every task run record its memory
state, with `none: no-project-memory` for this case and `none: none-selected` when project rows exist but none is chosen.
