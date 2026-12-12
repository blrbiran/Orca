# Membership read mode at boot

Issue #671. A command can change the membership-index setting before the panel's already loaded readers can use it. An operator needs to know what the panel has loaded and whether to restart it. Retain the boot-time read decision and the pump's existing setting lookup.

## Health

The socket health response gains a `membershipRead` object when boot wiring provides the bound read mode. It contains `configured` (`on` or `off`), `readMode` (`legacy` or `indexed`), and `restartRequired`. Compute `restartRequired` by comparing the setting with the mode at boot. `indexed` means the reader is configured to try the projection. The existing `derived.membership` facts still describe readiness and fallback. If the setting cannot be read, report it as `unknown` and omit `restartRequired`.

A restart with the setting off binds legacy reads. The previously installed triggers still enqueue dirty keys. The diagnostics slice keeps the documented explicit `orca store membership-exit` procedure as the owner of retirement. An automatic retirement at boot would turn a reversible setting flip into schema changes and could be refused by unknown dependencies. Evaluate that as a separate decision. Document how an operator can stop index writes with the existing exit procedure.

The command help names the restart requirement. Health reads stay bounded to the existing facts plus one settings-row read. Group and work-health payloads, the membership maintenance algorithm, and projection DDL stay as they are.

## Acceptance

- In an isolated running panel, toggle the setting from off to on and on to off. Health reports the current configured value, the boot mode and `restartRequired: true`. Restarting each arm observes the requested mode with `restartRequired: false`.
- Use open-summary parity tests to verify that legacy mode preserves the answer, including removals. Keep existing pump and projection tests. Validate that the explicit exit removes dirty triggers behind its existing inventory and dependency checks.
- Document the boundary of the tester's dirty-count criterion: setting off and restart select legacy reads. Stopping retained trigger writes additionally requires the existing explicit exit procedure.

## Disposition after independent review

The offline command is `orca control membership-exit --control-state-dir <dir>`. It previews by default, and `--apply`
retires the exact derived objects when no writer holds the store. Turn the setting off first to prevent reinstalling them
on the next start. Health's tri-state setting comes from `readOrchestrationSettings`, with local error handling and no
log traffic. Its boot mode comes from `deps.openMembershipRead`. A present `derived.membership` with
`configured: off` describes a retained projection whose triggers may still write. Document this alongside the
restart message. Report the original dirty-count criterion as pending if it still requires off plus restart alone.

Exercise both sides of a boot mismatch with isolated reboots. Pin the settings lookup cost and malformed-setting
behavior. Preserve the procedure and permission boundary of the existing offline exit. The issue ledger stays read-only.
