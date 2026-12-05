# Phase-2 architecture slices Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Land the first four executable slices of the four-repository master design: a structured `--json` envelope for unknown commands (#663), a read-only orphan-group inventory command (#664), the browser/layer boundary ratchet in the dependency gate (#651/#652 groundwork), and the deletion-ledger gate that later slices must satisfy (#660).

**Architecture:** Each slice is a small, independently releasable change with its own regression criteria, landed on `main` with `--ff-only` after its change gate. No new shared service, no schema migration, no change to wire responses or existing defaults.

**Tech Stack:** TypeScript, Node 22/24, Vitest, SQLite (`node:sqlite`), the existing CLI registry and generated docs pipeline.

**Spec:** `docs/superpowers/specs/2026-12-05-four-repository-master-design.md` (§5.1 browser boundary, §9 test/deletion governance, §14 slice table, §15.8, Appendix D).

## Global Constraints

- `CLAUDE.md` Rule 15: push only inside this session's `allow-push` window; forced forms never. Mutations only in `git clone --local` copies.
- Rule 13: published specs and `.superpowers/sdd/**` are never edited; corrections are appended.
- Rule 17: no test may read or write real `~/.orca`; every new read-only command takes `--control-state-dir`/`ORCA_CONTROL_DIR` and tests redirect it.
- Rule 18: per patch set `npm test` (changed part); no full/release gate unless the human asks.
- Existing behaviour of every command's text output and every existing `--json` body must not change (`tests/commands/drift.test.ts` regenerates docs from the registry).
- New errors use the existing code vocabulary: `control-cli-argument-invalid` for local argument refusals; no new codes without a doc row.
- Language: code, comments, commit messages in English; conversation and handoff in Chinese.

## Review Focus

- An unknown command with `--json` anywhere (`orca --json nope`, `orca nope --json`, `orca grp list --json`) must print exactly one envelope line and exit 1; without `--json` the stderr text and exit code must be byte-identical to today. (Task 1)
- `orca group orphans --json` on a store whose projects file is missing or invalid must refuse with a named code, never print an empty list (empty means "none", not "unknown"). (Task 2)
- The orphan inventory must never delete or mutate; `--apply` must not exist in this slice. (Task 2)
- A new `web/src → src/**` value import must fail the gate even if it is deep in the transitive graph (not just a direct import). (Task 3)
- A deletion-ledger entry whose evidence is missing, or which names a file that still exists, must fail the gate. (Task 4)

---

### Task 1: #663 — one envelope line for every refusal, including unknown commands

**Files:**
- Modify: `src/commands/run.ts` (`unknownCommand` signature and body)
- Modify: `src/cli.ts` (pass `io` through; remove duplicate help fallback only if unknownCommand covers it)
- Test: `tests/commands/unknownEnvelope.test.ts` (create)

**Interfaces:**
- Consumes: `localError`, `EntryRejection` (`src/entry/envelope.ts`); `CommandIo` (`src/commands/types.ts`).
- Produces: `unknownCommand(typed: readonly string[], io: Pick<CommandIo,"stdout"|"stderr">, json?: boolean, registry?: readonly CommandDef[]): number | null` — when `json` is true it writes `localError(new EntryRejection("control-cli-argument-invalid", message))` to stdout; otherwise the current stderr line. Returns `1` when a message was written, `null` when nothing is near (unchanged).

- [ ] **Step 1: Write the failing test**

```ts
import { describe, expect, it } from "vitest";
import { main } from "../../src/cli.js";
import { captureStreams } from "../scheduler/sandbox.js";

const parsed = (stdout: string) => JSON.parse(stdout.trim());

describe("#663: an unknown command answers with the one-line envelope under --json", () => {
  it.each([
    [["nope", "--json"]],
    [["--json", "nope"]],
    [["grp", "list", "--json"]],
    [["--json", "grp", "list"]],
  ])("one envelope line, exit 1: %j", async (argv) => {
    const { result, stdout, stderr } = await captureStreams(() => main(argv));
    expect(result).toBe(1);
    const lines = stdout.split("\n").filter((line) => line.length > 0);
    expect(lines).toHaveLength(1);
    expect(parsed(lines[0]!)).toMatchObject({
      schema: "orca-cli-response-v1", status: 0,
      body: { error: { code: "control-cli-argument-invalid" } },
    });
  });

  it("keeps the human text on stderr, and prints nothing on stdout, without --json", async () => {
    const { result, stdout, stderr } = await captureStreams(() => main(["nope"]));
    expect(result).toBe(1);
    expect(stdout).toBe("");
    expect(stderr).toContain("unknown command");
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/commands/unknownEnvelope.test.ts`
Expected: FAIL — `stdout` is empty for the `--json` arms.

- [ ] **Step 3: Implement**

In `src/commands/run.ts`, replace `unknownCommand` with the interface above: build the same message string once, then `if (json) io.stdout(`${JSON.stringify(localError(new EntryRejection("control-cli-argument-invalid", message)))}\n`); else io.stderr(`orca: unknown command …; did you mean orca ${suggestion}?\n`);`. In `src/cli.ts`, compute `json` from the hoisted argv (`hoistGlobalFlags(argv).includes("--json")` via the already-imported helper, or `argv.includes("--json")` after hoisting) and pass it.

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run tests/commands/unknownEnvelope.test.ts tests/commands/parse.test.ts tests/commands/help.test.ts tests/commands/domainHelp.test.ts tests/commands/removedNames.test.ts tests/commands/leadingGlobals.test.ts`
Expected: PASS (existing tests pin the human text and suggestion behaviour).

- [ ] **Step 5: Commit**

```bash
git add src/commands/run.ts src/cli.ts tests/commands/unknownEnvelope.test.ts
git commit -m "fix(cli): an unknown command answers the one-line envelope under --json (#663)"
```

---

### Task 2: #664 — read-only orphan-group inventory

**Files:**
- Create: `src/control/orphans.ts` (pure read over the store + projects file)
- Create: `src/commands/local/orphans.ts` (CLI formatter)
- Modify: `src/commands/domains/reads.ts` (new `group orphans` row)
- Test: `tests/commands/groupOrphans.test.ts` (create)

**Interfaces:**
- Consumes: `readProjectsFile`/`projectsFilePath` (`src/panel/projectsFile.ts`), `controlRepoKey` (`src/panel/controlOptions.ts`), `openExistingControlStore` or `DatabaseSync` read-only as `gc.ts` does.
- Produces:
  - `interface OrphanGroup { groupId: string; repoId: string; projectKey: string | null; archived: boolean; state: string }`
  - `interface OrphanReport { schema: "orca-orphan-groups-v1"; orphans: OrphanGroup[]; byRepoId: Array<{ repoId: string; projectKey: string | null; groups: number }>; unregisteredProjectKeys: string[] }`
  - `readOrphanGroups(stateDir: string, projectsFile: string): OrphanReport` — a group is orphaned when its `body.repoId` does not match any registered project's `controlRepoKey(...)`. `projectKey` is recovered by matching `sha256(projectKey).slice(0,8)` over known project keys when the repoId is of the `key-hash` shape, else `null`.

- [ ] **Step 1: Write the failing test**

Builds a temp state dir with a real SQLite store written through the real migration opener, two registered projects and three groups: two under registered repoIds, one under a synthetic `gone-<8hex>` repoId. Assertions: the orphan list contains exactly the synthetic group; `byRepoId` groups it; a missing projects file refuses with `control-projects-file-missing` (exit 1, envelope under `--json`); `--json` prints one envelope with `body.schema === "orca-orphan-groups-v1"`; the text form names the group id and project key; the store's `groups` rows and the projects file are byte-identical before and after.

Run it and observe FAIL (command unknown).

- [ ] **Step 2: Implement `readOrphanGroups` + row + formatter**

No `--apply`, no `--delete`; flags: none. Summary text states it is read-only and names what would remove an orphan (archive/remove project is the person's action).

- [ ] **Step 3: Regenerate generated CLI docs**

Run: `npm run gen:cli-docs` and inspect the diff (only the new command row appears).

- [ ] **Step 4: Run tests**

Run: `npx vitest run tests/commands/groupOrphans.test.ts tests/commands/drift.test.ts tests/commands/verbCoverage.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/control/orphans.ts src/commands/local/orphans.ts src/commands/domains/reads.ts tests/commands/groupOrphans.test.ts skills/orca-control/references docs/cli.md
git commit -m "feat(cli): list groups that belong to no registered project, read-only (#664)"
```

---

### Task 3: Browser and layer boundary ratchet in the dependency gate (#651/#652 groundwork)

**Files:**
- Modify: `scripts/check-imports.mjs` (add a `boundaries` section with a baseline ratchet)
- Modify: `imports-baseline.json` (add `boundaries`, generated with `--write`)
- Test: `tests/scripts/checkImports.test.ts` (extend)

**Interfaces:**
- Produces: the gate additionally reports `boundaryViolations: Array<{ kind: "browser-value-import" | "contract-back-edge"; from: string; to: string }>`, compared against `imports-baseline.json`'s `boundaries` array exactly like cyclic edges: any new violation exits 1; removing violations is free. `--write` regenerates both.

- [ ] **Step 1: Extend the test with two new criteria**

```ts
it("fails on a new web→src value import, including a transitive one", () => {
  // tree with web/src/a.ts importing ../../src/pure.js (value) and src/pure.ts importing src/store.js (value)
  // first run: baseline written with the current edges; second run after adding web/src/b.ts -> ../../src/other.js fails.
});
it("fails on a new contracts → application/storage edge but accepts a contracts → contracts edge", () => {
  // src/contracts/a.ts importing ../control/store.js is a violation; importing ./b.js is not.
});
```

- [ ] **Step 2: Run it to see it fail** (`gate does not know boundaries yet`).

- [ ] **Step 3: Implement**

Walk `web/src` with the same AST resolver, resolve specifiers with the web tsconfig (fallback: the root tsconfig plus `web/tsconfig.json` paths). A resolved target under `src/` reached by a *value* import (not `import type`, not `export type`) is `browser-value-import`. For files under `src/contracts/`, an edge into `src/control/`, `src/panel/`, `src/scheduler/`, `src/service/`, `src/flow/` is `contract-back-edge`. Compare against `baseline.boundaries ?? []` as sets.

- [ ] **Step 4: Generate the baseline and run the suite**

Run: `node scripts/check-imports.mjs --write` then `node scripts/check-imports.mjs` (expect RC 0, current violations recorded: today there are 7 browser value imports and no `src/contracts/` yet), then `npx vitest run tests/scripts/checkImports.test.ts`.
Expected: PASS; the reported current count is 7 browser imports.

- [ ] **Step 5: Commit**

```bash
git add scripts/check-imports.mjs imports-baseline.json tests/scripts/checkImports.test.ts
git commit -m "feat(gate): ratchet browser value imports and contract back-edges (#651 #652)"
```

---

### Task 4: Deletion ledger gate (#660)

**Files:**
- Create: `docs/superpowers/deletion-ledger.json` (array; starts empty)
- Create: `scripts/check-deletion-ledger.mjs`
- Modify: `package.json` (`"check:deletions"` script)
- Modify: `scripts/guardTests.mjs` (the ledger activates its own test)
- Test: `tests/scripts/deletionLedger.test.ts` (create)

**Interfaces:**
- Produces: `node scripts/check-deletion-ledger.mjs [--file <path>]` exits 0 when every entry is complete and honest:
  - `rule: "retired-behaviour"` requires `removed[]` non-empty with every path absent from the working tree, `caller_inventory` with non-empty `command`, `commit` matching `/^[0-9a-f]{7,40}$/`, and a `log` that exists.
  - `rule: "still-supported"` requires `removed[]`, `survivor[]` non-empty, `mutation` with `removed_test_red === true` and `survivor_red === true`, and `evidence` with `command`, existing `log`, `commit`.
  - unknown `rule` or unknown keys fail.
- The ledger file is an array of entries; the gate prints one line per problem and exits 1.

- [ ] **Step 1: Write the failing test** — five cases: valid retired entry (temporary tree with ledger + log file) RC 0; missing log RC 1 with a message naming the entry; `removed` path still present RC 1; still-supported without `survivor_red` RC 1; unknown rule RC 1.

- [ ] **Step 2: Run it to see it fail** (`script not found`).

- [ ] **Step 3: Implement the script and the package script.**

- [ ] **Step 4: Run it** — `node scripts/check-deletion-ledger.mjs` RC 0 on the empty ledger; `npx vitest run tests/scripts/deletionLedger.test.ts`.

- [ ] **Step 5: Commit**

```bash
git add docs/superpowers/deletion-ledger.json scripts/check-deletion-ledger.mjs package.json scripts/guardTests.mjs tests/scripts/deletionLedger.test.ts
git commit -m "feat(gate): a deletion ledger that refuses unproven removals (#660)"
```

---

### Task 5: Change gate and integration

- [ ] `TMPDIR=/tmp npm test -- --base main --maxWorkers=2 --reporter=dot` → record selected/passed/skipped/deferred exactly.
- [ ] `npm run build` and `node scripts/check-imports.mjs` and `node scripts/check-deletion-ledger.mjs` → RC 0.
- [ ] `git merge --ff-only` each slice's branch (or land the slices directly on `main` if developed there).

## Self-review notes

- Spec §14 lists these as slices 15 (#663/#664) and 13 (#660) plus §5.1's boundary rule; the plan covers them. #651's type generation and #646's read path are separate plans because they change runtime behaviour and need browser parity work.
- No task introduces a new error code, a schema migration, a wire change or a default change.
- `group orphans` is read-only by construction: no store handle is opened for writing, and the test asserts byte identity of the store and projects file.