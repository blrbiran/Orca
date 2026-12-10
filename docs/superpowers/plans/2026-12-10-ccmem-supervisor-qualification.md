# ccmem Supervisor Qualification Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Observe whether the exact retained release management code changes the fake loaded job, independently of the desired release pointer.

**Architecture:** Test-only private fixture using retained ccmem release code against two synthetic releases, a strict fake supervisor and no database. No alternate-label claim, production launch, or activation.

**Tech Stack:** Node built-ins, actual ccmem `scripts/lib/admin/release.mjs`, a normal local clone for the disposable mutation.

**Spec:** `docs/superpowers/specs/2026-12-10-ccmem-supervisor-qualification-design.md`.

## Global Constraints

No prod data, plist, CLI link, plugin link, paid call, actual launchctl or process signals. The fake uses one known label, domain and absolute temporary plist. Every file created by the probe is under its own private root. Preserve all existing ccmem criteria.

## Review Focus

- `use` without restart changes desired release but does not change loaded identity.
- `use` with restart reads the newly published plist, not the one the previous job was started with.
- `rollback` with restart restores the previous loaded identity as well as disk state.
- Dropping reload or ordering it before plist publication cannot pass on the basis of desired state alone.

### Task 1: Qualify release sequencing without a service

- [ ] In `docs/research/2026-12-10-ccmem-loaded-release-probe.mjs`, bind the actual release implementation from the `bf673551` clone and construct two synthetic releases with different `scripts/daemon/main.mjs` paths. Set all install/state redirects before loading release code. Seed an independent fake loaded record B. The fake independently validates domain, label, argument path and two allowed verbs; it only updates its private loaded record.
- [ ] Using a freshly seeded fixture per arm, assert that `cmdAdminReleaseUse(A, {restart:false})` leaves loaded B despite release-state/current and plist A; `cmdAdminReleaseUse(A, {restart:true})` sets those to A and loaded A; `cmdAdminReleaseRollback({restart:true})` selects previous B and clears the pointer. Do not call the actual CLI or start a service.
- [ ] Run the normal witness with `/usr/local/bin/node <probe> <exact-ccmem-clone> <private-scratch>`; capture and read full output. In a separate clone move reload before publication; identical command must fail for a loaded-program mismatch, not fixture startup or path error.
- [ ] Record observations and the limits: no old supervisor exclusion, no durable admission, no production rollback, and no ccmem product change.
