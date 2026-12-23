# Requirement-review max-output diagnostic and honest usage labels

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans. Steps use checkbox syntax.

**Goal:** Expose the real provider `max_output_tokens` failure from requirement review in existing round/run evidence and make booked/approximate/unknown usage labels truthful without schema or protocol changes.

**Architecture:** Preserve the single-call failure cause in the already-existing `run.drive.failureCause` for failed review completion and blocked-at-C, render a fixed marker only for the exact real ccloop record shape, and update the existing CLI/Web usage presentations using already-persisted fields. No new persisted key, schema version, provider call, or review-settlement expansion.

**Tech stack:** TypeScript, React Web, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-22-review-failure-evidence-design.md` including all 2026-12-23 review dispositions.

## Global constraints

- Match the exact real saved shape: failed outcome, normalized `codex-exit-error`, and full whitespace-trimmed `failureCause.detail === "Incomplete response returned, reason: max_output_tokens"`; no substring matching in arbitrary output, successful answer, or wrong cause/error.
- Persist only existing optional `run.drive.failureCause`; no new group/run keys; existing `summary` remains plain string. No schema migration or strict wire schema change.
- Ordinary completed failed review writes the fixed marker into existing round `summary`; blocked-at-C uses existing `blockedRunFields` to preserve cause and stays `reviewing`. Out-of-scope: making requirement-review usage settleable via `singleCallSettlement`/`recovery-retry`.
- Usage display labels `used` as booked, not exact provider spend; distinguish unknown, approximate null/numeric floor, lower bound and ordinary booked number. `used.tokens` and floor can differ.
- No real provider/live DB/state changes; tests use existing isolated fixture roots.

## Review focus

- Wrong marker variants (partial phrase, wrong case/punctuation, different code/cause, success with partial JSON) do not emit the fixed diagnostic.
- Failed complete review and blocked-at-C both expose `run show` `failureCause.detail`; blocked remains `reviewing` and offers no false settle action. Web RunReason renders only the exact fixed marker via existing field.
- Old records without marker keep legacy behavior; Web/CLI strict schemas parse old and new data without adding keys.
- Web aggregate runs table and CLI usage line label unknown/approximate/null/numeric floor/booked correctly; floor display is not masked by used.tokens, and no ordinary reported value is mislabeled as provider-attested.

### Task 1: Shared failure predicate + existing failure cause persistence

**Files:** `src/control/requirementReview.ts`, optional small helper beside existing `failureCause`/single-call helpers, tests under `tests/control/requirementReview*.test.ts` using `tests/control/fixtures/reviewWorld.ts` and existing single-call fixtures.

- [ ] Add focused tests with exact real `ccloop-single-call-record-v1` shape (failed + codex-exit-error + exact detail). Assert completed failed review round keeps `result: "failed"`/`why: "failed"`, no verdict, summary includes normalized code and fixed `max_output_tokens` phrase, and existing run has `failureCause.detail` in its existing field.
- [ ] Add negative cases: complete output with phrase in arbitrary JSON text, partial/wrong message, wrong code/cause, other `codex-exit-error`; no fixed marker, existing summary retained; no auto retry/accept/eligibility changes.
- [ ] Add blocked-at-C unknown-usage case where review handler keeps `failureCause` on blocked run via existing blocked-run facts path, remains `reviewing`, no round verdict, no new recovery command/claim. Existing `run show`/view supports the stored cause.
- [ ] Implement one shared pure predicate/helper and shared bounded cause builder without copying arbitrary stdout into new paths; integrate in existing completion transaction and blocked hook. Run RED before production change, then focused GREEN.

### Task 2: Existing CLI/Web read rendering and truthful usage labels

**Files:** `src/commands/domains/usageLines.ts`, `src/commands/domains/reads.ts` as needed, `web/src/ControlGroupView.tsx`, `web/src/RunReason.tsx`, corresponding `tests/commands`, `tests/panel`/`web/tests` locales, only existing wire fields.

- [ ] Add/adjust old-record tests first: old summary without marker keeps generic display; old run view without failure cause still parses. Add exact-marker test expecting fixed localized `max_output_tokens` explanation in text/JSON and Web RunReason; wrong/partial detail stays generic.
- [ ] Extend existing usage label logic to say booked (not exact provider spend) and show `unknown` for unknown work, approximate numeric floor vs null floor, lower bound separately, and ordinary booked value. CLI `run show` and Web runs table use same field semantics; no new persisted/view schema keys. Test `used.tokens != floorTokens` so floor display is observable; test ordinary booked number has no provider-attestation claim.
- [ ] Keep `run show` existing `failureCause:`/`detail:` output for exact and other failures; run CLI text output remains bounded/hygienic and no prompts/paths are added.
- [ ] Run focused tests with RED/GREEN logs and isolated mutation proving each new branch/test can fail; no edits outside scoped files. Run typecheck/build and affected Orca gate; capture logs, fix failures or report honestly.

### Task 3: Independent re-review, local integration, docs

- [ ] Independent reviewer inspects committed diff, spec, tests; fix any findings in new commits (no amends) and re-review.
- [ ] Commit product/tests separately from docs/plan. Fast-forward local main only after clean gate; rerun gate on a fresh `git clone --local` copy. Record actual results. Do not push until all session work complete and authorization permits.
