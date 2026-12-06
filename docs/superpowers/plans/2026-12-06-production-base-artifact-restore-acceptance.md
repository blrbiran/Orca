# Production base: artifact, restore, acceptance read — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the deployed-artifact base and the group-acceptance read path actually hold: a service can restart from an artifact, the artifact carries everything the running backend needs, restore owns the store it replaces, and the acceptance union no longer re-derives the group per task.

**Architecture:** Keep four programs and the existing CLI/service entry points. Fill the gaps the qualification design found: distinguish an artifact root from a checkout in the shared freshness checks, package the production closure and runtime assets into the artifact with manifest coverage, extract the service-lock acquisition so restore can take ownership without opening SQLite, and put the request-scoped synchronous read memo in front of the acceptance union while deduplicating the landing watch's two passes.

**Tech Stack:** TypeScript, Node 22+ `node:sqlite`, vitest, launchd/systemd service adapters already present.

**Spec:** `docs/superpowers/specs/2026-12-06-orca-refactor-qualification-design.md` (§2 P0.2/P0.4/P0.3-P0.5, §3 item 2), with `docs/research/2026-12-06-acceptance-union-read-cost.md`.

## Global Constraints

- Rule 14: verification output is redirected to a file and read whole; costs/counts only from tool output.
- Rule 15: no push, no forced git form. `--ff-only` merge, `branch -d`, non-forced `worktree remove` only.
- Rule 17: files outside the repo (snapshots, releases) come from env-redirected paths in tests; explicit modes 0700/0600.
- Rule 18: `npm test` (affected) per patch set and per merge; `test:full` only at release/on request.
- Existing criteria are rewritten only where the plan names them; each rewrite carries a `// Ruling:` line.
- Preserve byte-identical behaviour when an artifact is not configured: a legacy checkout install keeps exactly today's checks.

## Review Focus

- A user installs with no release artifact and restarts: must behave exactly as today (no new refusal).
- A user points `current` at an artifact and restarts: must start from the artifact, never silently from the checkout.
- A user restores an older snapshot while a second panel process is starting: must refuse, not interleave.
- A group with an unreadable sibling or a historical retry: acceptance must still refuse, scoped or not.
- A 30-task group's acceptance: cost must not grow with task count squared.

---

### Task 1: Artifact roots are not checkouts in the shared freshness checks

**Files:**
- Modify: `src/service/config.ts` (`checkDist`, add `isReleaseArtifact`)
- Modify: `src/service/command.ts` (`staleBuildWarnings`, restart branch)
- Modify: `src/commands/status.ts` (`webBundleOnDisk`, `serviceCodeCheck`)
- Test: `tests/service/command.test.ts`

**Interfaces:**
- Consumes: `servicePaths` from `src/service/paths.ts`; `readBuildInfo` from `src/service/distStamp.ts`.
- Produces: `export function isReleaseArtifact(root: string): boolean` in `src/service/config.ts` — true when `root/manifest.json` parses with `schema === "orca-release-artifact-v1"`. `checkDist(root)` returns `join(root, "dist", "cli.js")` for an artifact without scanning `src`; `webBundleOnDisk(root)` returns `{ level: "ok", digest }` for an artifact whose manifest lists `web/dist/index.html`, without importing `web/build-stamp.mjs`.

- [ ] **Step 1: Write the failing test** — restart from one artifact to another must not throw and must write the new entry.

```ts
it("restart from one artifact to another does not run checkout freshness checks", async () => {
  const s = await setup();
  const a = join(s.paths.panelDir, "releases", "a-1");
  const b = join(s.paths.panelDir, "releases", "b-2");
  for (const dir of [a, b]) {
    await mkdir(join(dir, "dist"), { recursive: true });
    await writeFile(join(dir, "dist", "cli.js"), "release\n");
    await writeFile(join(dir, "dist", "build-info.json"), JSON.stringify({ schema: "orca-build-info-v1", commit: "a".repeat(40), dirty: false, version: "0.1.0", treeSha256: "x", files: 1, builtAt: "t", node: "v" }));
    await mkdir(join(dir, "web", "dist"), { recursive: true });
    await writeFile(join(dir, "web", "dist", "index.html"), "release\n");
    await writeFile(join(dir, "manifest.json"), JSON.stringify({ schema: "orca-release-artifact-v1", commit: "a".repeat(40), builtAt: "t", version: "0.1.0", backendTreeSha256: "x", files: {} }));
  }
  await writeFile(join(s.paths.panelDir, "releases", "current"), `${a}\n`);
  const url = await answeringPanel();
  expect((await run("install", install.slice(2), seams(() => plantPanel(s.paths, url, 4242)))).result).toBe(0);
  await writeFile(join(s.paths.panelDir, "releases", "current"), `${b}\n`);
  const again = seams(() => plantPanel(s.paths, url, 4243));
  const restarted = await run("restart", [], again);
  expect(restarted.result).toBe(0);
  expect((JSON.parse(readFileSync(s.paths.configFile, "utf8")) as { entry: string }).entry).toBe(join(b, "dist", "cli.js"));
});
```

- [ ] **Step 2: Run it and see it fail**

Run: `npx vitest run tests/service/command.test.ts -t "restart from one artifact"` — expected: FAIL with `ENOENT … /src` or `ERR_MODULE_NOT_FOUND … build-stamp.mjs`.

- [ ] **Step 3: Implement** — add `isReleaseArtifact`; in `checkDist`, when artifact, verify `dist/cli.js` and `dist/build-info.json` exist and return the entry; in `webBundleOnDisk`, when artifact, verify the manifest lists `web/dist/index.html` and the file exists, return ok with the manifest's hash for that path; in `staleBuildWarnings`, skip the checkout checks for an artifact and instead verify its manifest. Mutation to name in the commit: remove the `isReleaseArtifact` branch → this test fails.

- [ ] **Step 4: Run it green**

Run: `npx vitest run tests/service/command.test.ts` — expected: all pass, including the untouched checkout cases.

- [ ] **Step 5: Commit** — `fix(release): restart from one artifact to another does not run checkout checks (#644)`

---

### Task 2: `release build` refuses a stale build; restart re-verifies the manifest

**Files:**
- Modify: `src/service/release.ts` (`buildReleaseArtifact`)
- Modify: `src/service/command.ts` (restart branch: call `verifyReleaseArtifact` before writing files)
- Test: `tests/service/release.test.ts`, `tests/service/command.test.ts`

**Interfaces:**
- Produces: `buildReleaseArtifact` throws `ServiceRejection("service-dist-stale")` when the checkout's `src/**/*.ts` is newer than `dist/cli.js` (reuse `checkDist`).

- [ ] **Step 1: Failing test** — a checkout whose `src/a.ts` is newer than `dist/cli.js` must be refused by `buildReleaseArtifact` with code `service-dist-stale`; a restart at an artifact whose `dist/cli.js` was edited after `use` must exit 1 without writing service files.

- [ ] **Step 2: Run, see fail** (`buildReleaseArtifact` currently succeeds).

- [ ] **Step 3: Implement** — call `checkDist(checkout)` in `buildReleaseArtifact` before staging; in restart, when `currentReleaseEntry` is non-null call `verifyReleaseArtifact(currentRelease(parent))` and let `ServiceRejection` produce `rejected: …` exit 1.

- [ ] **Step 4: Green** — `npx vitest run tests/service/release.test.ts tests/service/command.test.ts`.

- [ ] **Step 5: Commit** — `fix(release): package only a fresh build and re-verify the manifest on restart (#644)`

---

### Task 3: The artifact carries the runtime closure and the installed data

**Files:**
- Modify: `src/service/release.ts` (payload list + manifest + `ArtifactManifest` fields)
- Create: `src/service/runtimeAssets.ts` (the named asset list and production-closure copy)
- Test: `tests/service/release.test.ts`

**Interfaces:**
- Produces: `export const RUNTIME_ASSETS = ["flows/builtin", "skills/orca-control"] as const;` and `export function copyProductionClosure(checkout: string, into: string): number` — copies `node_modules` packages reachable from `npm ls --omit=dev --parseable --all`, preserving each package's relative path under `node_modules`; returns file count. `ArtifactManifest` gains `nodeModules: number`, `assets: string[]`.
- `buildReleaseArtifact` throws `release-closure-missing` when `node_modules` or any `RUNTIME_ASSETS` entry is absent.

- [ ] **Step 1: Failing test** — fixture checkout with `node_modules/zod/package.json` and `flows/builtin/x/template.yaml`: artifact contains both, manifest covers every copied file, and removing `flows/builtin` from the checkout makes `buildReleaseArtifact` throw `release-closure-missing`.

- [ ] **Step 2: Run, see fail.**

- [ ] **Step 3: Implement** — copy the closure and assets into staging before hashing; walk staging once for the manifest (already does); record counts.

- [ ] **Step 4: Green** plus `node -e` witness: resolve `ccloop/package.json` from `<artifact>/dist/cli.js`'s directory and print the path; assert it is under the artifact.

- [ ] **Step 5: Commit** — `feat(release): the artifact carries its runtime closure and installed data (#644)`

---

### Task 4: Default boot reports its build identity; status compares it

**Files:**
- Modify: `src/panel/staticFiles.ts` (export `defaultDistDir`)
- Modify: `src/panel/server.ts:369-379` (use the default dist dir when `--dist` is absent)
- Modify: `src/commands/status.ts` (`serviceCodeCheck`: compare an artifact's running identity by listing it rather than "not compared")
- Test: `tests/panel/panelHealth.test.ts`, `tests/commands/status.test.ts`

**Interfaces:**
- Produces: `export const defaultDistDir = (): string => join(dirname(fileURLToPath(import.meta.url)), "..", "..", "web", "dist");` (moved out of the module-private constant).

- [ ] **Step 1: Failing test** — a panel created without `--dist` reports non-null `build` when a `dist/build-info.json` exists beside the loaded module.

- [ ] **Step 2: Run, see fail** (`buildInfo` is null today).

- [ ] **Step 3: Implement** — always compute `opts.distDir ?? defaultDistDir()` for the identity read; in `serviceCodeCheck`, when the panel's checkout is an artifact root, report `ok` only if a build-info exists there and its `commit` equals the artifact manifest's `commit`, else warn.

- [ ] **Step 4: Green.**

- [ ] **Step 5: Commit** — `fix(panel): the default boot reports its build identity and status compares it (#644)`

---

### Task 5: Restore takes ownership without opening SQLite, and verifies the snapshot manifest

**Files:**
- Create: `src/service/serviceLock.ts` (extracted acquisition/assert/release)
- Modify: `src/control/store.ts` (use the extracted primitive)
- Modify: `src/control/storeSnapshot.ts` (`restoreStore` verifies the manifest; bounded streaming copy; stage+sync)
- Modify: `src/commands/local/store.ts` (acquire the lock; drop the socket-only refusal; `--panel-stopped` no longer sufficient alone)
- Test: `tests/control/storeSnapshot.test.ts`, `tests/service/serviceLock.test.ts`

**Interfaces:**
- Produces: `export interface HeldLock { readonly nonce: string; release(): void }`, `export function acquireServiceLock(stateDir: string, options?: { recovery?: boolean; startTimeOf?: (pid: number) => Promise<…> }): Promise<HeldLock>` throwing `ControlError("control-writer-active")` when a live owner exists, `export function assertServiceLock(stateDir: string, nonce: string): void`.
- `restoreStore` gains no new permissive flag; it requires `options.heldUntil: string` (the nonce) and calls `assertServiceLock` immediately before the rename.

- [ ] **Step 1: Failing tests** — (a) restore with a live lock held by another process refuses `store-restore-locked`; (b) a snapshot whose sidecar manifest hash does not match its bytes refuses `store-restore-manifest-mismatch`; (c) restore publishes atomically and keeps the prior DB; (d) a 64 MiB snapshot is copied without `readFileSync` of the whole file (witness: peak buffer bounded via a small streaming copy function's unit test).

- [ ] **Step 2: Run, see fail.**

- [ ] **Step 3: Implement** — move lines 88-125 of `store.ts` into `serviceLock.ts` (owner read/write/mkdir/rename/recovery-lock; no SQLite); `openControlStore` calls it; `runStoreRestore` acquires it, verifies the manifest, stages `control.sqlite.restore-<ms>` with `copyFileSync` + explicit fsync, checks integrity, renames, removes its own sidecars only after the rename, then releases.

- [ ] **Step 4: Green** — `npx vitest run tests/control/storeSnapshot.test.ts tests/service/serviceLock.test.ts tests/service/command.test.ts`.

- [ ] **Step 5: Commit** — `fix(store): restore owns the store before it replaces it and verifies the snapshot (#644)`

---

### Task 6: The acceptance union is derived once per read

**Files:**
- Modify: `src/control/groupAcceptance.ts` (`acceptanceCommands`)
- Modify: `src/control/landingWatch.ts:94-95` (one scoped pass for landed + all)
- Modify: `src/control/baseCheck.ts`, `src/control/deliveredAcceptance.ts`, `src/control/requirementReview.ts` (same scope at their synchronous call sites)
- Modify: `scripts/check-read-budgets.mts` (new acceptance workload budget)
- Test: `tests/control/acceptanceReadScope.test.ts` (new), `tests/control/readScope.test.ts`

**Interfaces:**
- Produces: `export function acceptanceCommands(scopedStore…` unchanged signature, now wrapped in `withReadScope` internally; `export function acceptanceCommandViews(store, groupId, which: readonly string[]): { landed: Result; all: Result }` in `groupAcceptance.ts` so the landing watch computes both inside one scope.

- [ ] **Step 1: Failing test** — a 30-task group's `acceptanceCommands(..., "all")` issues fewer than 400 SQL (measured with `installControlReadCounters`), and 5→15→30 tasks grow no faster than 4× per tripling; a group with a bad retry source still throws the same code.

- [ ] **Step 2: Run, see fail** — measured today: 32,731 SQL at 30 tasks; with a scope: 155 (`/tmp/orca-accept-scope-probe.log`).

- [ ] **Step 3: Implement** — wrap the body in `withReadScope(store, …)`; add `acceptanceCommandViews` and use it in `landingWatch`; add the acceptance arm to `check-read-budgets.mts` (30 tasks ≤ 400 SQL, and the 15→30 ratio ≤ 4).

- [ ] **Step 4: Green** — task test plus `npx vitest run tests/control` filtered to acceptance/landing tests.

- [ ] **Step 5: Commit** — `perf(control): derive a group's acceptance commands once per read, not once per task (#644)`

---

### Task 7: Gate, documentation, and local merge

- [ ] **Step 1:** Record the measured before/after (SQL, elapsed, runtime, load) in `docs/research/2026-12-06-acceptance-union-read-cost.md`.
- [ ] **Step 2:** Update the three handoffs' rolling sections; keep the Orca section in ccloop/ccmem bounded (replace, do not append).
- [ ] **Step 3:** `npm run gate` → log, read whole, exit 0; `npm run check:deletions`.
- [ ] **Step 4:** `git checkout main && git merge --ff-only <branch>`; re-run `npm run gate` on main; push per the session allowance.

## Self-review notes

- Spec coverage: P0.2 package/activation (Tasks 1–4), P0.4 restore (Task 5), acceptance read (Task 6), gate/docs (Task 7). P0.3 counters and ccloop/ccmem/SyncSkill slices are explicitly out of this plan (separate designs, need their own repos' gates).
- Type consistency: `isReleaseArtifact`, `HeldLock.nonce`, `defaultDistDir`, `acceptanceCommandViews` are each defined once and consumed by name.
- Review Focus lines each have a test: legacy install (Task 1 Step 4), artifact restart (Task 1 Step 1), lock race (Task 5 Step 1a), corrupt sibling (Task 6 Step 1), 30-task cost (Task 6 Step 1).