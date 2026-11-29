# Specification: "I could not ask" is not "it is not there"

> 2026-11-29 · Orca · status: **proposed** · tester #592
>
> Orca decides "is this pid still the process I started" and "is this process group empty" by running `ps`. When `ps`
> cannot be run — a sandbox, a restricted container, a `seccomp` profile — the code treats "no answer" as "no such
> process", and four call sites then fail in four different, all wrong, ways.

## 1. The exact defect

`ps` can fail three ways, and only one of them means "gone":

| errno / exit | meaning | what the code does today |
|---|---|---|
| exit 0 with output | the pid exists | fine |
| exit 1, no output | there is no such pid | fine |
| `ENOENT` from spawn | `ps` is not installed | treated as "no such pid" |
| `EPERM` from spawn | `ps` exists but may not be executed here | treated as "no such pid" |

Four call sites, measured by the tester inside a Codex sandbox where `spawn(ps)` answers `EPERM`:

| Site | Call | On failure | Consequence |
|---|---|---|---|
| `src/chain/lock.ts:19` | `execFile("ps", ["-o","lstart=","-p",pid])` | `catch { return null }` | `acquireChainLock` throws `cannot read this process's own start time`: **a chain cannot start at all** |
| `src/service/processInfo.ts:4` | `spawnSync("ps", …)` | `status !== 0` → `null` | pid-reuse protection silently stops working |
| `src/control/store.ts:58` | `execFileSync("ps", …)` **with no try** | throws | `openControlStore` fails: **the panel and the control plane cannot open**, reported as a bare execFile error |
| `src/chain/launch/claudeCode.ts:91` | `execFile("ps", ["-A","-o","pid=,pgid="])` | throws | `leftoverProcesses` (the only reading of "did this session leak a process") throws out of a finished session |

`isProcessAlive` in the same file already gets this right (`process.kill(pid,0)` and `EPERM` ⇒ alive). The distinction is
known; four call sites did not use it.

An important scope note: this matters beyond testers. A container without `ps`, a CI image built `FROM scratch`, and any
sandboxed agent are Orca's target environments, and in all of them the panel currently refuses to open.

## 2. Goals

1. A `ps` failure is **a third answer**, not one of the two existing ones, everywhere Orca asks.
2. The two call sites that are on a **critical path** (`openControlStore`, `acquireChainLock`) degrade with a named
   reason, not an exception and not a silent success.
3. A reading that exists only to report honest state (`leftoverProcesses`) never becomes a new failure source.
4. `ENOENT` and `EPERM` are distinguishable in the message, because the fix differs: install `ps` versus run somewhere
   it is allowed.

## 3. Non-goals

- Replacing `ps` with a platform API in this change. A kernel source (macOS `proc_pidinfo`, Linux `/proc/<pid>/stat`) is
  the better answer on paper, but it is three platform-specific implementations and it does not cover "the pid's start
  time of a process I cannot `kill`", which is the case the chain lock actually needs. It belongs behind the same
  tri-state interface, later.
- Removing `ps` from the test suite's assumptions.

## 4. The design

### 4.1 One tri-state type, one reader

```ts
export type ProcessReading<T> =
  | { kind: "known"; value: T }
  | { kind: "absent" }                                  // ps answered: no such pid
  | { kind: "unavailable"; errno: "ENOENT" | "EPERM" | "EACCES" | "OTHER"; detail: string };
```

`src/service/processInfo.ts` gains `readProcessStartTime(pid): Promise<ProcessReading<string>>` and
`readGroupMembers(pgid): Promise<ProcessReading<number[]>>`. The existing `processStartTime(pid): string | null` stays as
a thin wrapper for the callers that genuinely only need `string | null` **and can live with "unavailable" reading as
"absent"** — it must be documented as such, and every remaining caller named in the code.

The errno is taken from `error.code` on the spawn error (`ENOENT`, `EPERM`, `EACCES`) and from a non-zero exit that
produced no stdout as `absent` (that is how `ps` says "no such process").

### 4.2 The four call sites

| Site | Behaviour with `unavailable` |
|---|---|
| `acquireChainLock` | throws `ChainRejection("chain-start-time-unreadable")` whose message names the errno and the fix. A chain that cannot prove its own identity must not start — but it must say why in one line |
| `lockState` (reading another holder) | treats the holder as **unknown**: returns `{ kind: "held", holder }` with `identityUnverified: true` rather than `stale`. Refusing to steal a lock is the safe direction, and the field makes it visible |
| `openControlStore` | records the owner with `started: null, startTimeUnreadable: "<errno>"`. Recovery then requires the nonce match alone (it already re-reads the owner and compares nonces) and says so in the recovery record. The store **opens** |
| `runClaudeSession`'s `leftoverProcesses` | `null`, with the reading's errno on the returned object (`leftoverProcessesUnavailable`). `0` and "cannot tell" stay distinguishable |

### 4.3 What stays as it is

`isProcessAlive` already answers correctly (`kill(pid,0)`, `EPERM` ⇒ alive). Its one remaining gap is that `EPERM` also
means "exists but not mine", which for pid-reuse is fine (a reused pid is not mine either, and the callers compare start
times when they care).

## 5. Where the change lands

`src/service/processInfo.ts` (the tri-state readers), `src/chain/lock.ts`, `src/control/store.ts`,
`src/chain/launch/claudeCode.ts`, `src/service/manager.ts` + `src/service/servicePanel.ts` (signatures), and one new
rejection code in `src/chain/rejection.ts`. `src/entry/discovery.ts` keeps using `isProcessAlive`.

## 6. Criteria

1. **`openControlStore` opens where `ps` is refused.** A store opened with an injected `ps` that answers `EPERM` returns
   a store whose owner records `startTimeUnreadable: "EPERM"`; the process does not throw. Mutation: remove the
   `unavailable` branch → the criterion gets the raw execFile error.
2. **A chain lock refuses by name.** `acquireChainLock` under the same injected `ps` rejects with
   `chain-start-time-unreadable` and a message containing `EPERM`; mutation: return `null` from the reader → the
   rejection is the old natural-language sentence with no errno.
3. **A leaked-process reading never throws.** `runClaudeSession` returns with `leftoverProcesses: null` and
   `leftoverProcessesUnavailable: "EPERM"`; mutation: drop the catch → the call throws.
4. **`ENOENT` and `EPERM` differ in the text.** Both criteria above assert the errno appears; a criterion with a `ps`
   that does not exist asserts `ENOENT`.
5. **Three-way state is observable on the reader itself.** `readProcessStartTime` with an injected executor returning
   (exit 0, text), (exit 1, no text), (spawn `EPERM`) produce `known`, `absent`, `unavailable` respectively. This is the
   criterion the other four rest on, so it comes first.
6. **No behaviour change where `ps` works.** The whole existing suite stays green with no injected failure; every new
   branch is reached only through the injected executor.

## 7. Honest boundaries

- Injected `ps` is not a sandbox. The tester observed `EPERM` on macOS inside Codex's sandbox; whether a given container
  answers `ENOENT`, `EPERM` or a non-zero exit with a permission message is unverified. Criterion 5's injected matrix is
  where this is pinned, and it does not depend on any real sandbox.
- `lockState` choosing "held but unverified" over "stale" is a deliberate trade: it refuses to steal a lock it cannot
  check. A machine that loses `ps` permanently will accumulate stale locks a person must remove. The alternative — treat
  unknown as stale — lets two chains run at once, which is worse.
- The chain lock still needs a start time to prove identity. If `ps` is unavailable there is no fallback in this change;
  the chain names the reason and stops. Making it work there needs §3's kernel source.