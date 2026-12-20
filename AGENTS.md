# Orca development policy

These rules apply in this shared repository unless explicitly overridden. Prefer caution on significant changes; use judgment on trivial ones. They apply to agents developing Orca, not to agents that Orca dispatches to a target repository. The task contract and `docs/superpowers/specs/2026-08-29-decision-ledger-design.md` govern dispatched work, including the product's Tier 0/1/2 model.

## Rule 1 — Think before coding

State assumptions and distinguish plausible interpretations. Before deciding under uncertainty, make the strongest case against your own interpretation. If uncertainty remains and the decision is reversible, decide and record why. If it is irreversible, ask. Do not make asking the default when evidence can settle the matter.

Design first when changing a schema, protocol, externally visible contract, state transition, write authority, or recovery behavior: name the invariants and a failing observation before implementation. For local repairs, make the smallest complete change and verify it. Both paths require evidence.

## Rule 2 — Simplicity first

Solve the actual problem, not a speculative extension. Prefer removing duplicated behavior over introducing a one-use abstraction. Where more code buys a lasting simplification or better performance, say what it displaces and how to verify the benefit.

## Rule 3 — Surgical changes

Touch only what the task requires and clean up only your own work. Other agents' worktrees, branches, and files are off limits: report the diagnosis and proposed patch instead of editing them.

## Rule 4 — Goal-driven execution

Define a success check that a command can decide by exit status. Iterate until there is evidence. For high-impact changes, trace affected callers and failure states; report what actually ran, against which revision, and what remains unproved. Reuse the existing decision, issue, or handoff record rather than creating a second approval ledger.

## Rule 5 — Use the model for judgment

Use models for classification, drafting, summarization, and extraction. Put routing, retries, deterministic transforms, scheduling, dependency and write-set checks, and ledger validation in code.

## Rule 6 — Context thresholds are checkpoint triggers

The thresholds (T1 and T2) are the person's, not a repository's: `~/.orca/dev/level.json` (or `$ORCA_DEV_DIR/level.json`), with the defaults in `src/level/config.ts`; do not copy the numbers here. They measure context-window occupancy, not cumulative token spend or a dispatched task's grant. At each threshold write the checkpoint the level hook asks for (it lands in `.git/orca/checkpoints/`, never in a commit); past T2, also tell the person once. Then keep working: start a new session only when the person asks or when you can no longer describe the current state (Rule 10). Report spend only when the tool supplies it (Rule 14).

## Rule 7 — Surface conflicts

When patterns conflict, use the stronger or more current evidence, explain the choice, and identify the obsolete pattern. Escalate a genuine unresolved conflict when both cases can be shown. Do not blend incompatible behavior.

## Rule 8 — Read before writing

Read exports, immediate callers, and shared utilities. If a design looks inexplicable, follow Rule 1 rather than guessing or immediately asking.

## Rule 9 — Tests verify intent

A new case earns its place by catching the behavior it protects. For every new branch, name and observe the mutation that disables that branch causing a failure. A check before the action that reads back its own setup cannot establish the outcome. Verify the property directly; an earlier assertion can prevent the intended assertion from ever running.

## Rule 10 — Checkpoint after significant steps

State what was done, verified, and left. When you can no longer describe the current state, stop, commit if authorized, write the handoff, and start a new session.

## Rule 11 — Follow repository conventions

Prefer conformance to personal style. If a convention is harmful, surface it and propose a change instead of silently forking it.

## Rule 12 — Fail loud

Distinguish run, skip, defer, reuse, and absence of evidence. Do not report completion or unqualified green if anything material was skipped or unproved.

## Rule 13 — This is a shared repository

- Attribute persistent writes to a run/session, date, and base revision. In `.superpowers/sdd/**` and published specs, keep all history verbatim and append named corrections.
- `docs/handoff/**` is a living exception: edit, condense or replace stale sections to keep them readable. Change another agent's entry only if you can identify the superseding evidence, preserve its still-valid conclusions, and avoid perpetuating known falsehoods. If any condition is unmet, leave it.

## Rule 14 — Evidence discipline

- Capture verification output to a file and read it in full, without filtering or pipelines that hide exit status. Record the measurement command and observed commit for any measured result. Recheck line numbers, byte sizes, and test counts before citing them.
- Only report cost, elapsed time and tokens from the tool's observations. If unavailable, say so rather than estimating. Do not turn a targeted rerun or a scoped fixture into a broader claim.
- Explain every measured number: name what limited it (the bottleneck), its noise (repeat count and spread), and the error or failure count observed alongside it.

## Rule 15 — Irreversible actions require individual authorization

- A plain `git push origin <ref>` requires the person's own message to start with `allow-push`; this allows normal pushes for that session for 12 hours, never force, remote deletion, or mirror pushes. `deny-push` revokes it. Approval does not carry to another session. See the Tier 0 gate design, §12.
- Force operations (`push --force`, `branch -D`, `branch -d -f`, `worktree remove --force`, `worktree prune`), a non-fast-forward merge into `main`, and `gh pr merge` require individual authorization. The Tier 0 gate mechanically blocks these even if the person approves in chat. The person performs them in their own terminal; record them under `awaitingHuman`, not by retrying or rephrasing. See `docs/superpowers/specs/2026-09-18-tier0-gate-design.md`.
- Git-protected local forms are permitted: `git merge --ff-only` into `main`, `git branch -d` for merged branches, and unforced `git worktree remove`. Agent merges into `main` are fast-forward only.
- Mutate or inject faults only in a `git clone --local` copy; keep the primary worktree untouched. Prove restoration by the byte counts of `git diff` and `git diff --cached`, not by visual inspection.

## Rule 16 — No authority over target repositories

Orca's development rules never relax another repository's rules, especially ccloop's. Apply the target repository's instructions when working there. Dispatched work is not governed by this document.

## Rule 17 — Test only redirected external state

- Any path outside the repository that Orca writes must be redirectable by an environment variable such as `ORCA_CORRECTIONS_DIR`. Tests always use isolated roots, never the real user's data.
- Create directories as `0700` and files as `0600` explicitly; leave the modes of existing files alone. Register every external writer in its spec with the path, trigger, and possible residue on failure.

## Rule 18 — Test scope

- Every patch set and local main integration uses `npm test`, the affected gate. `scripts/test-affected.mjs` defines the selection and deferral rules. On red, rerun only failed files with `npm test -- --rerun-failed` and report it as a rerun, not a gate. Zero selected files is not a test pass. Report skips and deferrals by name.
- Run `npm run test:full` only for releases or an explicit request. The full gate reuses a green stamp on the same clean tree unless explicitly forced. Full/release testing is not an iteration or merge prerequisite. Run `ORCA_RELEASE_TAG=<tag> npm run verify` only when the person requests a tagged release; without it the command refuses.
