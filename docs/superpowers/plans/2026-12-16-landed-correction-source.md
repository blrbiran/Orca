# Landed Correction Source Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The current Orca correction exporter publishes the actual landed choice from one immutable, attributable Git observation.

**Architecture:** Share the existing closure rule and selected repository/target. The exporter consumes only private prepared evidence; its v1 transport and scheduling remain unchanged. Slice B is not activated here.

**Tech Stack:** TypeScript, Git objects, Vitest, existing ccmem CLI v1.

**Spec:** `docs/superpowers/specs/2026-12-16-landed-decision-publication-design.md`, Slice A and Independent review disposition.

## Global Constraints

Public correction list/commands remain compatible; new source fields are internal. No new database, migration or second writer. Keep ccloop exact S14 and existing wire. Preserve mounted project aliases. Use clean Node 22.23.4 and private roots; never access the live panel, real memory store or paid provider. Mutations only in `git clone --local`, with both restored diff sizes 0. Record actual selected, skipped, deferred and report status. User expressly approved direct execution after independent spec review.

## Review Focus

Moving ref (one observed file set and OID), alias vs recipient cwd, incomplete/contradictory recorded-decision edge, checked-out private work branch, terminal execution status while an export is in flight. Witness the first four at the real sender seam. Keep runtime close and source branch tests for the fifth and nearby command invariants.

### Task 1: Real Git source and one v1 sender

**Files:** `src/control/ledgerAtRef.ts`, `src/control/correctionState.ts`, `src/control/correctionPublication.ts`, `src/memory/correctionExport.ts`, `src/panel/controlAssembly.ts`; `tests/memory/correctionExport.test.ts`, `tests/memory/correctionSourceIntent.test.ts`, `tests/panel/closeAwaitsCorrectionExporter.test.ts`, `tests/corrections/coarseTargets.test.ts` only as required by the private interface.

**Interfaces:** Keep `readCorrectionList(deps, options)` and its wire type unchanged. Add `readCorrectionsForPublication(deps, options): Promise<CorrectionPublicationItem[]>` using the same repository/target selection and one shared closure predicate. Each private item has `correction`, `repositoryPath: string | null`, `withdrawn`, and `source`: `open`, `unavailable` with typed reason, or `landed` with `oid`, `original`, `decision` and predecessor. Exporter dependency `listCorrections` accepts this private type. `readLedgerAtRef` retains its existing public semantics; private source resolves with no inherited object-store overrides or replacements, walks the OID using a shared commit reader with a total cap (32 MiB and 4,096 blobs), and indexes decision/overturn identities per observation. Source reasons are bounded and never log ledger contents.

- [ ] Add a real Git witness at the exporter seam: `source A` closes with `chose: "persist on disk"`, `because: "landed reason"`, and original `chose: "in memory"`; move the selected ref to B before the send. Assert one v1 send with all three literals and no B content. No recorded alternative in the correction. Check private evidence does not appear in the public list. Adapt the preceding historical wrong-content witness as named by the user's approval rather than erasing the dated spec history.
- [ ] Add contrasts for one eligible correction whose public list is closed with missing/wrong matching edge (no publish, bounded reason), a valid coarse/pending one-row close, and a valid closure visible on an internal ref only (no publish). Keep authority checks close to each side effect; named original absence and same-ID duplicate must not render. Add alias/cwd and Git replacement witness. Observe old sender wrong/missing behavior before production changes.
- [ ] Implement shared selector and bounded reader; switch only the `exportCorrectionsPass` call site to prepared evidence and the already selected cwd. Keep the existing renderer limits and sync status/backoff. Update stand-ins to supply authored synthetic evidence rather than inferring from a fake ref. Do not introduce a persistent cache or alter active/frozen memory reads.
- [ ] Run `TMPDIR=/tmp npm test -- tests/memory/correctionExport.test.ts tests/memory/correctionSourceIntent.test.ts tests/control/correctionState.test.ts tests/corrections/coarseTargets.test.ts tests/panel/closeAwaitsCorrectionExporter.test.ts --maxWorkers=2 --reporter=dot`; read receipt/output. Named clone mutations: use the moving ref again, render the record-time choice/reason, allow a wrong overturn, allow internal fallback. Measure a same-ref observation with two related corrections to verify one read if possible, without advertising whole-product performance.
- [ ] Seek independent code review, then run the usual affected gate at frozen candidate and actual fast-forward main compared to its prior revision. Record a missing exact build or a real ccmem opt-in accurately rather than replacing real fixture evidence with an installed package. Commit and merge only a qualified slice.
