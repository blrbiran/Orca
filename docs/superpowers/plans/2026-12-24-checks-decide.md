# Plan: the checks decide

Spec: `docs/superpowers/specs/2026-12-24-checks-decide-design.md`. Orca session `59935efd`. Every task starts from a failing
test; every new branch gets a mutation that a test catches.

ccloop (branch `work/2026-12-24-checks-decide`), in this order:

1. `src/controller/setupTree.ts` (record, restore), exported as `ccloop/setup-tree`: S2 on real repositories.
2. `setupCommands.ts`: every command runs, the outcome lists failures and put-back paths, restore on every exit: S1, S2.
3. `runLoop.ts` and the prompts: S4, S5.
4. `sh -c` at the four sites (P4); the Codex setting and the saved-result reader (P5).
5. Affected gate, known reds, build; fast-forward; push; then Orca repins.

Orca (branch `fix/800-damaged-decision-rows`, after the retirement of the pre-existing-failure question):

6. `service/loginPath.ts`, `config.ts`, `command.ts`: P1-P3.
7. `checkCommand.ts` (one `prepare` for every site, `sh -c`) and the sites of S6; the ladder (S7).
8. Plan version 6 wording and the split instruction: S8, S9.
9. Named corrections in the specs of 2026-10-07 and 2026-11-04. Gate, deferred files, fast-forward, release, the paid run.
