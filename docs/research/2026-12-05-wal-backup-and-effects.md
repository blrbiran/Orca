# WAL backup primitive and effect census

Orca #653 · 2026-12-05 · session `0e36ab9d` · source tree `18a47ca2` plus `2026-12-05-wal-backup-drill.mjs`. Qualification only. No store mode or production files changed.

## Backup primitive

Run `node docs/research/2026-12-05-wal-backup-drill.mjs` on a new temporary directory. On Darwin arm64, both Node v24.22.3 and v22.23.4 exited 0. The drill checks actual WAL/FULL PRAGMAs, pins an older read transaction, commits `before` into the uncheckpointed WAL, takes `VACUUM INTO` and a bare copy of the main file, and then commits `after`. The bare copy passed SQLite integrity/FK checks but had neither receipt. The VACUUM snapshot reopened with `before`; the original live DB contained both `after` and `before`. This demonstrates why integrity alone does not qualify a backup and why replacing the current store with a verified old backup loses accepted work. It is not a test of Orca backup installation, `-shm` permissions, old-binary rollback, power loss, or external effect reconciliation.

## Current opener, busy versus quiescent WAL

`TMPDIR=/tmp node --import tsx docs/research/2026-12-05-wal-opener-drill.mts`, tested on `feat(cli): compact group list responses over the control socket (#648)` plus this script. Node v24.22.3 and v22.23.4 on Darwin arm64 both exited 0. A live WAL read transaction made the current `openControlStore` refuse `database is locked`; after the synthetic connections closed, the same opener took the real service lock, returned to DELETE + FULL and retained the committed marker. This also checks that the refused open did not strand a lock. It does not qualify an older build matrix, a read-only directory with missing sidecars, or power loss.

## External effects to qualify

| Boundary | Existing evidence | Unclosed failure before NORMAL |
|---|---|---|
| ccloop launch | `src/control/webDispatch.ts` inserts immutable envelope, run and `work-claim`; `src/control/executionDriver.ts` calls `accept` with stored generation/envelope and uses a receipt/probe for the same execution identity. | If loss includes intent/run creation, the next claim may mint a different `runId` and `ownerToken`. Same-envelope idempotence alone does not prove the second identity is safe. Prove recovery from the external execution record or sync the intent before launch. Do not start a second run in the absence of that proof. |
| Provider/flow side effects | `src/flow/effects.ts` creates `eff-<uuid>` and includes it in the work prompt; returned `remoteId` can mark the record applied. | The ID can disappear with the confirmed intent or the provider might not honor it. Replaying with a new ID or assuming absence from a missing receipt is unsafe. Enumerate consumers of the key, prove bounded lookup, and leave ambiguous effects parked. A separately durable barrier may be needed. |
| Git landing/publication | `src/control/schedulerBridge.ts` records landing intent, and the production driver records accepted work and observes Git. | Compare actual Git heads/refs and operation identity before any merge, retry, push or cleanup. Qualify after loss of both the acknowledgement alone and of the preceding intent. |
| Agent installation table updates | `src/control/agentUpdates.ts` reserves the frozen request in `agent_update_outbox`, checks the peer's operation ID, request digest and table hashes, and finalizes the command receipt. | Recovering a pending row and recovering a missing row are distinct. Simulate completed peer update with the outbox reservation absent and with only local finalization absent. Keep the per-operator fence until the same operation's evidence proves a result. |
| Memory exports | `src/memory/correctionExport.ts` describes idempotent ccmem correction apply; `src/memory/outcomeOutbox.ts` freezes an eligible run's payload and applies it through the ccmem boundary. | Verify target plus payload identity remains stable across stale-store restart, including a cancellation or replacement, before relying on replay. |
| Usage, delivery and cleanup | Production driver stores report/acceptance and eventually removes result copies or workspaces. | Simulate stored cursor/receipt loss after external acceptance or cleanup. Released allowance, unknown usage and preserved candidate evidence must not be replaced by a guessed final settlement or another launch. |

These are qualification questions, not claims of currently reproducible defects. Still inventory installed/command openers, scheduled launches and filesystem delivery, then inject receipt loss at current production boundaries. Preserve `DELETE+FULL`; qualify `WAL+FULL` separately from a later `NORMAL` rollout. No production toggle is justified by this drill.
