# Plan: retire the pre-existing-failure report and its question

Spec: `docs/superpowers/specs/2026-12-24-retire-preexisting-failure-question-design.md`. Orca session `59935efd`. One branch
(`fix/800-damaged-decision-rows`); each task starts from a failing test and ends with `tsc` and its own suites.

1. **Plan version 6** (`loopPlans.ts`, web labels and pins): the marker line for versions 4-5 only; the setup wording of
   S7 in the same commit. Red first: a version 6 contract still carries the line; versions 1-5 keep their stored bytes.
2. **The review's fact** (new `redAtBase.ts`): one line per check a task run is remembered by and that is red at the group's
   base. Red first: a one-attempt run gives no line today.
3. **Remove** the module, the recording, the reported base run, the review's wait, the `allow-fix` exception.
4. **Remove** the command, verb, route, payload, result, error codes, brief lines and web card; retire the stored success.
   Red first: a stored success of the verb stops reading once the verb goes.
5. **Generated and frozen lists**: `gen:cli-docs`, skill references, `644-*.json`. Then the regex of acceptance 6.
6. Gate (`npm test -- --base main`), deferred files directly, then fast-forward.
