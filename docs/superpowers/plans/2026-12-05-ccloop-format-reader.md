# ccloop controlled format reader Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Qualify the controlled accepted-record reader without producing a tagged run or changing any success wire.

**Architecture:** Decode and validate the accepted-record identity and strict keys before discriminating its optional storage tag in `readAccepted`. All current state reads and proofs still use the legacy decoder, after format selection; legacy writes preserve their existing bytes.

**Tech Stack:** Node 22, ccloop TypeScript, Zod, Vitest, real built CLI.

**Spec:** `docs/superpowers/specs/2026-12-05-ccloop-format-admission-design.md` with independent review disposition. Session `b2fcfd26`, 2026-12-05.

## Global Constraints

Code is in the sibling ccloop checkout, whose CLAUDE.md applies. Do not rewrite existing criteria without the ccloop-specific authorization, add a production tag, change start envelope/features/success response, run a provider, push or repin. Backward producer, archive, direct reads and mixed writer qualification are separate tasks; this plan has no writer activation.

## Review Focus

Identity/key/path error precedence; no acceptance of malformed tags (`null`, non-string, empty, oversize, multiline); no missing-state success on a tagged unsupported run; no change to success bytes with untagged data; existing lock-held rewrites retain explicit `json-v1` only when the fixture had one.

### Task 1: Recognize explicit legacy and refuse unsupported controlled records

**Files:** `src/control/store.ts`, a new `tests/control/storageFormat.test.ts` in ccloop. Add no parallel lock or secondary persistence file. Use existing `ControlProtocolError` from `src/control/protocol.ts` and `readAcceptedOptional` for absence as before.

- [ ] Add named decoder and built CLI criteria using a private directory, the real protocol envelope/hash and one valid active record. Real `inspect` and `collect`: untagged and explicit `json-v1` agree byte-for-byte in stdout/exit, `future-v1` is exit 2 and `control-storage-format-unsupported`, non-string/malformed is exit 2 and `control-storage-format-invalid`. Test malformed identity/unknown unrelated keys still `control-accepted-invalid`; untagged true absence retains the old result. Cover unknown selection preceding both readable and damaged usage, no proof writes and no false `absent`. Use the independently built pin for the legacy bytes/exit witness, not a hand-coded response. In-process lock-held accepted rewrites retain `json-v1` (not required for records without that key). Write and run the tests against a built old tree; distinguish read failure from missing `dist`.
- [ ] On the read schema allow only the new optional field as an uninterpreted value; keep the other identity fields strict. After successful identity parsing classify its syntax with the exact grammar in the reviewed spec; only known explicit `json-v1` enters the current decoder. AcceptedRecordV1 may carry `storageFormat?: "json-v1"`; write schema validates that literal or no tag. Do not write the tag at admission. Existing transitions spread the read record; verify unknown, claim/seal, relaunch and mechanical settlers actually preserve it or document any unqualified path. Plain ENOENT handling stays unchanged. This is not permission to redirect any other reader.
- [ ] `npm run build`, then `./node_modules/.bin/vitest run --minWorkers=1 --maxWorkers=2 tests/control/storageFormat.test.ts tests/control/collect.test.ts tests/control/command.test.ts`; compare built exact pin legacy CLI output. Run `npm test -- --base <ccloop base> --minWorkers=1 --maxWorkers=2`; run typecheck if not integrated. Mutate each new decision in a separate `git clone --local` retaining original branch, confirm its named red, restore or preserve labeled private evidence. Revalidate test counts/output, check no existing criteria changed, take code review and commit on the candidate branch.

The Orca B/B′, stop, failed cleanup, archive/read-evidence and actual writer revocation tests are subsequent release gates. Do not push or repin solely from this task.
