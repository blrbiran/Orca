# Panel close: three process-level observations

Issue #644 / #649 · 2026-12-05 · Orca session `b2fcfd26` · source tree `40e5f15c` (`test(gate): the release chain pins the dependency gate, and the driver's B' re-inspect is a read site`).

`TMPDIR=/tmp node --import tsx docs/research/2026-12-05-panel-close-arms.mts` from the Orca checkout, Darwin arm64, Node 24.22.3. The program is a witness of the current defect, not a passing product criterion for the intended close. Each arm starts a separate real HTTP/socket panel using the normal driver and pump in private state, with only the external ccloop binary replaced. The fake RPC reaches the real pump's `listAgents` call and holds its response until the controlling process has observed a close, a signal handler, or a dead process. No provider request, real data or service manager is involved.

| Arm | Before releasing the fake response | Outcome |
|---|---|---|
| Direct `StartedPanel.close()` | `close()` resolved and removed the owner while the fake `listAgents` had not returned. | Exit 0, no `shutdown` receipt. After release, two real passes logged `database is not open`: auto-start and projection. |
| SIGTERM | The signal handler had run; the service owner was still present, `closed` not resolved. | Exit 0, exactly one `shutdown` receipt, no `database is not open` lines. |
| SIGKILL | Process exit reported `SIGKILL` while the fake was still blocked; service owner remained. | No `shutdown` receipt and no late store diagnostic. The fake was released by the harness, not the dead panel. |

This confirms the pump/store race for direct close, not the cause of every prior log line. The artificial `listAgents` refusal is common to all arms; only the direct close touched the closed store. No active execution, integration check, interrupted membership backfill, service-manager stop budget or power loss was tested. Keep the separate lifecycle boundaries from the [direct-close design](../superpowers/specs/2026-12-04-direct-panel-close-drain-design.md). The reproducer does not by itself establish which store-bearing futures need to be drained.
