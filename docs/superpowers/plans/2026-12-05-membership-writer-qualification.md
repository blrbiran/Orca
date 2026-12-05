# Membership Writer Qualification Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans for inline execution. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Qualify the installed exact membership schema against real ordinary panel writers without enabling a production installer.

**Architecture:** Use the actual panel composition and socket commands over a disposable DB. Observe canonical rows, command receipts, invalidation and repair as separate states. Rerun the independent compiled exit drill rather than duplicating rollback code.

**Tech Stack:** TypeScript, node:sqlite, Vitest, Unix socket, compiled Node CLI.

**Spec:** `docs/superpowers/specs/2026-12-05-membership-writer-qualification-design.md` (independent review disposition included).

## Global Constraints

No production files, flag, format, service, user DB, or Web default change. Use a private store and disabled execution port. A flow writer, real deployment package, and Linux remain unqualified without dedicated execution.

## Review Focus

- A successful import can be invalidated by its revision update even with a broken INSERT trigger; check whole-command behavior and distinguish it from the isolated INSERT criterion.
- A ready schema may have wrong facts; default boot must not trust or rewrite them.
- Equal response content alone doesn't distinguish indexed selection from fallback; require positive observation of indexed SQL and a nonempty diagnostic witness.
- A replayed receipt must not dirty an already repaired fact.
- Compiled source-build exit does not certify a managed service deployment, production backfill restart, or open-route cursor.

### Task 1: Verify ordinary writers and opt-out over the real panel

**Files:** Create `tests/panel/membershipWriterQualification.test.ts`. Reuse `workspace`, `trackSocketPanel`, `untrackSocketPanel`, `overSocket`, `createPanelServer`, `openControlStore`, `advanceGroupMembership`, and `readOpenGroupSummary`. No new product interfaces.

- [ ] Boot fresh through the same panel constructor as the CLI with a tracked, valid plan registered in the disposable projects registry. Confirm an actual open-route response and absence of membership objects. Install exact DDL through the test-owned store before the next boot. Import via socket and require 201/imported plus the persisted receipt and new group/key. After independently acquiring the released store, repair and observe `open`.
- [ ] Set status/task eligibility as fixture setup and first repair that write. Drive archive, unarchive, close, unclose through real socket commands. At each step use the live revision; require successful response and receipt, canonical mark match, prior fact removal and exact dirty key before repair. After the bounded owner turn, require the expected fact, unchanged authority/receipt state and no dirty row. Replay a previously applied command with the exact original body and check it leaves the fact clean.
- [ ] Compare the legacy and indexed full reader inside `readOnlySnapshot`, with separate request caches, a nonempty unreadable witness and an indexed-query observation. Put an intentionally incorrect fact under an exact clean manifest. Default boot must read canonical data and leave fact/dirty/progress unchanged.
- [ ] Run the focused new file and neighboring `groupMembershipBackfill`, `membershipGc` and `openGroupReadVerification` suites. Prove red in a `git clone --local`: in one arm remove enqueues for import; in one arm remove UPDATE enqueue only for terminal transitions; in one arm force default reader adoption of the intentionally wrong fact. Record the exact failure assertions and verify clone restoration byte counts. Do not call this an isolated proof of INSERT; the earlier bare INSERT test serves that role.
- [ ] Rerun `TMPDIR=/tmp <node> --import tsx docs/research/2026-12-05-membership-exit-drill.mts <rollback root> <candidate root>` with Darwin Node 22/24 and record actual built roots and any Linux/deployment gap. Run the affected gate using the exact installed ccloop pin and record selection, exit, skips/deferred, plus build and import gate.
