# Requirement Shape Gate Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans.

**Goal:** Make an explicit exported API shape visible at acceptance, and carry confirmed deviations into review.

**Architecture:** Distinguish explicit quoted exports from ordinary examples in `ideaCodeShapes.ts`. Use one browser-safe predicate across the server, CLI and Web. Use the existing decision receipt and evidence response in review.

**Tech Stack:** TypeScript, React, Vitest, SQLite.

**Spec:** `docs/superpowers/specs/2026-12-12-requirement-shape-gate-design.md`, with the disposition section taking precedence.

## Global Constraints

No protocol version change, paid model, installation or deploy. `acceptedIdeaShapes` stays out of resplit. Compare actual quoted formal parameter shapes. Keep plain ambiguous examples advisory. Do not restart the prior #679/#680 gate.

## Review Focus

Affirmative export versus a negative or sample call, prose-only omission of a sourced export, explicit override persistence, original versus approved shape in review, and agreeing CLI and Web behavior.

### Task 1: Carry the explicit shape through acceptance and review

- [ ] Add failing coverage in `tests/control/ideaCodeShapes.test.ts` and `tests/control/requirementIdeaShapes.test.ts` for the tester's quoted-path export followed by a prose-only agreed mention, affirmative different export, and negative or example contexts. Prove override persistence and resplit isolation.
- [ ] Add a test with `acceptedIdeaShapes` in the review prompt and wiring. Verify the guidance scopes `checked` to signature-specific criteria and distinguishes approved alternate forms from omissions.
- [ ] Run the tests on the base and read the named reds. Add the optional positive confirmation field and common predicate and wire acceptance, CLI, Web and review. Verify CLI retry and Web dialog paths use that predicate.
- [ ] Run the targeted files and selected `npm test` with the exact S14 build paired to the locked package. Run import checks. Use a local clone for directional mutations. Send the verified candidate to the controller for independent review and integration.
