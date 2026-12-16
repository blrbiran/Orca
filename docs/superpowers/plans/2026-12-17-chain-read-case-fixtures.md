# Chain Read Case Fixtures Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Remove launcher fixture allocation from C6 and C7 while preserving the owning HTTP, Git-record and session checks.

**Architecture:** Extract the common panel setup for a supplied target list. C6 supplies one private minimal Git repository; C7 supplies no targets and uses real cookie auth. Keep the writer-bearing setup and its cleanup ordering otherwise unchanged.

**Tech Stack:** TypeScript, Vitest, existing Git and panel fixtures.

**Spec:** `docs/superpowers/specs/2026-12-17-chain-test-boundaries-design.md`, first slice and independent review disposition.

## Global Constraints

Do not change production, watcher/detach behavior, semantics of any written chain record, the full writer teardown, or earlier criteria in C1–C5 and C8–C11. No reenactment of the denied full CLI probe. Test owns all Git, auth and temp roots. This slice does not resolve #678.

## Review Focus

- A removed fixture writer root should not be recreated by either read-only case.
- Wrong-key 401s must not mask endpoints that stopped mounting.
- The genuine running record and lock must still prove holder gone and later live on the same chain.
- Failed setup should not leak acquired fixture-owned resources.
- No depletion of protections for cases that really launch a writer.

### Task 1: Narrow C6 and C7 test setup

**Files:** Modify only `tests/panel/chainsApi.test.ts`.

- [ ] In C6 and C7 take the list of direct private TMPDIR entries before setup and assert the difference contains no new `orca-fake-claude-*`. In C7, valid authenticated GET must return `{ repos: [] }`, and both valid POSTs must return named `repo-not-found`; keep the original wrong-key requests with CSRF material. Run `npm test -- tests/panel/chainsApi.test.ts -t 'C6|C7' --maxWorkers=1`. Expect old setup to allocate the unused fake agent and C7 to have a nonempty target list.
- [ ] Extract the common isolated `createPanelServer` setup parameterized by a repo list and existing options overrides. Keep real writer cases using existing `makeChainRepo` and `fakeClaude`, and existing cleanup dependencies. In C6 use `tempRepo` and register its root before panel startup so the true running record and lock still work. In C7 use the no-target setup and one real session for both signing controls. Do not register new production seams.
- [ ] Re-run the selected two cases, then the ordinary test file if it is permitted as-is. In an independent local clone, restore the per-case original setup separately to show each allocation assertion red; verify both diffs after restoration. Use affected verification before merge and separately after actual main integration. Leave the previous writer-lifetime negative qualification open.
