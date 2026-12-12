# Membership Read Mode Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans or superpowers:subagent-driven-development.

**Goal:** Report when the selected membership reader differs from the running panel's mode.

**Architecture:** Derive health from a single current settings lookup and the existing bound boot mode. Keep the offline exit responsible for removing the derived objects.

**Tech Stack:** TypeScript, SQLite, Vitest, local socket.

**Spec:** `docs/superpowers/specs/2026-12-12-membership-read-mode-design.md`

## Global Constraints

No change to dispatch, group JSON or projection writes. No use of production data or the live panel.

## Review Focus

Both mismatch directions, restart applying the selected mode, unknown setting with no false restart hint, and retained projection facts while off.

### Task 1: Show the boot-time mode and pending restart

- [ ] Use the socket fixture to write the setting and read health, with restarts in both directions. Assert structured current setting, boot mode and restart requirement. Cover a malformed setting separately.
- [ ] Run the fixture against the old route and observe the missing status.
- [ ] Add `membershipRead` to the health schema and route, reading the existing settings once. Use the existing boot-bound mode even when the setting changes. Explain retained triggers and offline exit in the CLI guide.
- [ ] Run the focused health, parity and pump tests, then the affected and import gates with exact S14 and installed pin. Independently review before fast-forwarding.
