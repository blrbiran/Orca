# Orca CLI Open-Read Cost — Design and Review Disposition

Issue #646 · 2026-12-11 · Orca session `cf39e14b` worktree · **spec version 2 (post-review disposition)**.
Base: `77ef7717cd8dbe9e92b9360ae5b3231cb31a11dd`. Design only: no code, plan, schema, deployment, production/user data, paid run, push or merge.

## Carry-forward

- The proposed `cli-health` route and its open-count substitution are **withdrawn**. Do not implement them.
- Preserve `totalGroups`, V1, `status --json`, `doctor`, and the existing fallback chain unchanged.
- The next gate is **measurement of existing routes**, not a product change: actual socket/CLI A/B on one cache, varying archives, open groups, wakes, and verified/live membership.
- Field-driven decoration of `/group-list` is an **optional candidate** only; it is not the hotspot and must not ship before parity plus dominant-work attribution.

## 1. Review disposition

These are the independent review's decisions (2026-12-11), not user instructions.

1. **Withdraw the status slice.** The proposed socket-only `cli-health` that reported `openGroups` instead of `totalGroups` is provisionally rejected. It changes `orca status --json` because the panel check's fact is serialized in the checks array (`src/commands/status.ts:692-700`), not only the text line. It also cannot reproduce two V1 facts from an open-only read: the `workHealthFacts` fold subtracts blockers for **readable terminal groups** and needs the legacy summary's **historical unreadable diagnostics** to decide which terminal groups were readable. An open-only group set has neither, so blockers would diverge. If the count is preserved, the status slice buys no server work; there is therefore no status slice this round.
2. **Preserve the current status read path.** `work-health` first, then legacy `summary`+`recovery`; exact `404 route-not-found` fallback only; `doctor` and both JSON shapes unchanged. `totalGroups` stays the meaning of the panel line.
3. **Text group-list decoration is optional, not a hotspot fix.** The field predicate below may be considered only as a separate candidate with identical cache, error and reset semantics. Route-level measurement shows `group-list` and `/summary` both at 4,601 executions because both call `readDecoratedSummary`; no route-level saving was observed. The function-level overview is 127 executions / 18.7 ms at 300 archives and four open groups. The measured text cost is dominated by the full summary the text contract requires.
4. **The next gate is A/B measurement.** No product redesign before output parity and dominant work are isolated on the same cache. The earlier probe is a count witness, not a savings claim.

## 2. Measured baseline

Synthetic fixture from `buildControlPollFixture` (real import/archive operations): 4 open groups, 300 archived groups, 3 tasks each. Node v24.22.3, SQLite 3.54.1, Darwin. Five warm in-process socket requests after one warm-up; medians. No production or user data.

Commands (temporary probes, not committed; run from the repository root so `tsx` resolves):

```sh
TMPDIR=/tmp ARCHIVES=300 node --no-warnings --import tsx /tmp/orca-646-read-cost-probe.mts
TMPDIR=/tmp ARCHIVES=300 node --no-warnings --import tsx /tmp/orca-646-fn-probe.mts
```

The first boots `buildControlSocketApp` on a temporary Unix socket and wraps `db.prepare`/`JSON.parse` with `installControlReadCounters`; the second calls the read functions directly. Logs: `/tmp/orca-646-read-cost-probe.log`, `/tmp/orca-646-fn-probe.log`, both at commit `77ef7717`.

| Route | median ms | SQL executions | SQL rows | group-body parses | response bytes |
|---|---:|---:|---:|---:|---:|
| `GET /work-health` | 208.209 | 5,818 | 5,502 | 1,216 | 175 |
| `GET /group-list?fields=<text fields>` | 187.460 | 4,601 | 3,381 | 304 | 83,288 |
| `GET /open-groups` (median; first request 400/304) | 33.659 | 100 | 374 | 4 | 3,241 |
| `GET /summary` | 214.448 | 4,601 | 3,381 | 304 | 213,105 |
| `GET /overview` | 19.573 | 119 | 393 | 20 | 3,084 |

| Read (function level) | median ms | SQL executions | group-body parses |
|---|---:|---:|---:|
| `readControlSummary` (undecorated) | 198.517 | 5,188 | 304 |
| `readControlOverview` | 18.681 | 127 | 20 |
| summary + overview (decorated) | 199.447 | 5,209 | 304 |
| `readControlRecovery` | 31.803 | 1,216 | 912 |
| `readOpenGroupSummary` (reset) | 14.109 | 95 | 4 |
| open summary + overview | 14.632 | 104 | 4 |

The two probes disagree on the absolute summary execution count at the same fixture shape (route 4,601; direct 5,188 / 5,209). Only comparisons **within** a probe are used below. Resolving that discrepancy is part of the next gate; no figure here is a benchmark baseline.

**Archived-wake confound.** The fixture inserts three pending wakes for every archived group (`tests/control/fixtures/controlPollPerformance.ts:128`): 900 rows here. `deferredWakeRows` reads each wake's group body (`src/panel/controlViews.ts:2464-2483`), so the 1,204 body reads seen in `/work-health` are about 304 from the summary plus 900 from wakes, and recovery's 912 parses are about 900 wake reads. The `/work-health` − `/summary` execution delta (1,217) is therefore mostly fixture wake handling, not inherent blocker counting. No decision may cite recovery as a hotspot from this fixture.

**Counts vs timing.** Executions and parses were identical in every sample; wall time was not (one `/work-health` sample took 1.17 s under concurrent load). Counts are the reproducible witness. Milliseconds are indicative and must be measured again under the next gate, reported separately.

What survives as fact: text group-list and `/summary` both ran 4,601 executions, because both decorate; the function-level overview is 127 executions at 300 archives and four open groups, but no route-level saving was measured. The summary, not the decoration, is the text path's dominant work. The open summary reader is 95 executions / 4 parses. The `/open-groups` route adds terminal counts only on a cold count state (first request 400/304; later 100/4).

## 3. Current code path

- `src/panel/controlApi.ts:341-347` — `readDecoratedSummary`: full `readControlSummary`, then `readControlOverview`, then `needsYou`/`awaitingConfirm`.
- `src/panel/controlApi.ts:359-367` — socket `group-list` always decorates, then projects requested fields.
- `src/panel/controlApi.ts:697-704` — socket `work-health`: decorated summary plus `readControlRecovery`, with a catch that zeroes only blockers.
- `src/control/workHealth.ts:39-55` — shared fold; `totalGroups` is `summary.groups.length`; blockers subtract only readable archived ids.
- `src/commands/status.ts:75-97`, `:129-148`, `:690`, `:692-700` — compact read, exact-404 fallback, legacy reads, JSON checks array.
- `src/commands/domains/reads.ts:562`, `:564-579`, `:583-598`, `:600-621` — text fields, compact request/fallback, project filter, formatter.
- `web/src/controlState.ts:19` — Web already uses `OPEN_READ = true`; untouched.
- `src/panel/controlViews.ts:1237-1261`, `:1267-1305`, `:1307-1342`, `:2418-2455`, `:475-494` — summary, open summary, per-group unreadable handling, recovery scan, blocker rows.
- `src/control/groupMembershipProjection.ts:66-101`; `src/control/archivedMark.ts:17-28`; `src/flow/groups.ts:91`; `src/panel/controlViews.ts:1209` — membership, terminal kind, Flow predicate.

## 4. What remains

### 4.1 Status: no change

No new route, no count substitution. The existing `work-health` remains the first choice; legacy `summary`+`recovery` remains the fallback. Any future status proposal must first show a fold that preserves archived-blocker subtraction and historical unreadable diagnostics, or it must not change the output at all.

### 4.2 Text group-list decoration: optional candidate

A request needs overview/`needsYou`/`awaitingConfirm` decoration iff its field set contains `needsYou` or `awaitingConfirm`. Text fields (`src/commands/domains/reads.ts:562`) contain neither. If adopted later, it must keep:

- **Same snapshot/cache:** one read scope, the same `GroupSourceCache` sharing as today; no second group walk.
- **Same error mapping:** schema/authority refusals keep their codes and statuses; no new fallback.
- **Same reset semantics:** snapshot only, no cursor accepted, no `resetRequired` emitted; `/open-groups` and `/summary` keep the `(epoch, generation, changeSeq)` meaning.
- **Same contract:** identical schema, field order, omission/null rules, project filter, archived-last order and text bytes. Fieldless JSON stays on `/summary`; `--json --fields` naming either decoration field keeps the decorated path.

Measured effect: the function-level overview is 127 executions / 18.7 ms at 300 archives and four open groups. At route level, text `group-list` and `/summary` both measured 4,601 executions because both call `readDecoratedSummary`; no route-level saving was observed. The 4,601-execution summary remains. This does not solve the text hotspot. The per-group `scheduler_wakes` read is a bounded overview cost, not a success proxy; no gate may assert its absence as proof of improvement.

### 4.3 Non-goals

- No change to `/summary`, `/groups`, `/group-ids`, `/open-groups`, `/group-history`, `/work-health`, auth, tiers, DTOs or upstream protocol.
- No change to the Web `OPEN_READ` default or history surfaces.
- No schema, index, journal, materialisation, cache or latency target.
- No change to `totalGroups`, `status --json`, `doctor`, or the text formatter/#688 work.

## 5. Semantics to preserve

- **Project:** text list includes `repoId`, filters client-side, archived last.
- **Flow:** Flow groups stay out of the summary and text list (`flowRoleSql`); their blockers still count in V1, unchanged.
- **Closed/archived:** terminal labels and counts unchanged; unreadable terminal diagnostics remain the summary's.
- **Invalid:** malformed membership is a diagnostic, not an archive; diagnostic lists and whole-read refusals keep their statuses.
- **Old peer:** exact `route-not-found` is the only fallback; denial, malformed or truncated responses never fall back.
- **Reset:** snapshot routes emit no cursor/reset; cursor meaning stays with `/open-groups` and `/summary`.

## 6. Executable next gate

Measure first, decide after. One fixture and one panel process per run, one warm request per route, then reset counters per sample. Report counts and timings separately; assert output parity and work attribution, never a millisecond threshold and never a zero-wake proxy.

**Matrix.** Archive count {0, 20, 200} × open groups {4, 50} × wakes {none, three per archived group, three per open group} × membership {verified projection installed, live classification}. Arms, all on the same cache and store snapshot:

- A: `GET /work-health` (current status read).
- B: `GET /summary` + `GET /recovery` (legacy fallback).
- C: `GET /group-list?fields=<text fields>` (current decorated text).
- D: the same route with decoration skipped, as a fixture-local variant only (not product code).
- E: `GET /open-groups` (reference shape).

Record per arm and sample: SQL executions, rows, prepares, `JSON.parse` counts split into group/work/run bodies, response bytes, and client-observed wall time. Run the real CLI child (`orca status`, `orca status --json`, `orca group list`) against the same panel and record socket paths and wall time including startup separately.

**Criteria.**

1. **Parity:** A and B produce identical `work-health` facts and identical CLI text/JSON; C and D produce identical text bytes and identical JSON shape/key order, including archives, closed, Flow-hidden, unreadable and project-filtered fixtures; every error case keeps its existing status and never falls back.
2. **Attribution:** with wakes = none, the `/work-health` − `/summary` delta is reported from counters, not assumed; with wakes = archived, show the wake share; with wakes = open, show that the remainder is bounded by open groups. Report whether `readControlSummary`, `readControlRecovery`, or the overview dominates each arm. No optimization is proposed until this table exists.
3. **Membership modes:** verified and live must yield identical facts/output; report their counter difference. If they differ in output, stop and record the divergence.
4. **RED witnesses:** before any candidate edit, the parity/attribution criteria must fail for the intended reason in a clone; after it, a mutation removing the field predicate or restoring decoration must make its named criterion fail. Exact-404 fallback mutations must also be seen red.

**Commands.**

```sh
npx vitest run tests/panel/controlWorkHealth.test.ts tests/panel/controlGroupList.test.ts tests/commands/compactReads.test.ts tests/commands/groupListStatus.test.ts
TMPDIR=/tmp npm test -- --base <parent-commit>
npm run build
```

The fixture-driven A/B harness is a separate local script under `/tmp`; it must not write user data. Report file counts, skips and deferrals verbatim.

## 7. Open questions

1. Is field-driven decoration worth a slice at all given that the summary is the dominant text cost? The review's default is **no** unless the gate shows the decoration share is material on a real archive/open mix.
2. Should the next measurement also cover the `readControlRecovery` share with wakes = none, to decide whether recovery narrowing deserves its own design? The review treats it as a separate question.
3. If text list later moves off the full summary, which fields can be served without changing the text contract? Not answered here.

## 8. Integration handoff

Carry only: (a) this disposition, (b) the preserved-semantics list, (c) the measurement matrix and criteria. Do not carry the withdrawn `cli-health` interface or the open-count substitution. The spec's version is `2`; cite it with the base commit above.

## Appendix A — Disposition record (2026-12-11)

| Item | Disposition | Reason recorded |
|---|---|---|
| `GET /api/control/cli-health` | Withdrawn | Changes `status --json` and `totalGroups`; open-only fold cannot preserve archived-blocker subtraction or historical unreadable diagnostics. |
| Open count in the panel line | Rejected | Same reasons; preserving the old count leaves no status work to save. |
| Status fallback chain and `doctor` | Preserved | V1 compatibility; exact-404 fallback only. |
| Text `/group-list` field predicate | Optional candidate, not approved | Same-cache/error/reset semantics required; does not address the dominant full-summary cost. |
| Zero-wake assertion | Removed | Bounded overview cost, not a success proxy. |
| `/work-health` recovery delta | Reclassified as confounded | Fixture inserts 900 pending wakes; the delta is mostly wake body reads. |
| Next action | Measurement gate only | Parity plus dominant-work attribution before any product edit. |

This appendix is the reviewer's record, not a user decision and not an implementation plan.

## Correction (2026-12-12, session `48287286`) — supersedes four statements above

The preceding text is kept verbatim. These four corrections override it; where they conflict, this section wins.

1. **Session identity.** The header's session is `cf39e14b`; this design and disposition were written in session `48287286`. The base commit `77ef7717` is unchanged.
2. **`/group-list` V1 does emit `resetRequired: true`.** §4.2's “no `resetRequired` emitted” and §5's “snapshot routes emit no cursor/reset” are wrong for `group-list`. V1 calls `readDecoratedSummary(null)` (`src/panel/controlApi.ts:365`), which calls `readControlSummary` with a null cursor and therefore sets `resetRequired: true` (`src/panel/controlViews.ts:1255-1257`); the route spreads that summary into the response (`controlApi.ts:366`). Any field-driven decoration candidate must preserve that mandatory `resetRequired: true`, not remove it. The `/open-groups` cursor meaning is unchanged.
3. **Preserving the old count rejects only the proposed replacement.** §1 item 1's “If the count is preserved, the status slice buys no server work” overclaims. Preserving `totalGroups` only shows that the proposed **open-count substitution** is incompatible with V1 facts; it does not prove a status path that keeps the count can never save work. The withdrawn item is the substitution route, not every future status optimization.
4. **Baseline parity is not expected to fail.** §6 criterion 4's “before any candidate edit, the parity/attribution criteria must fail” is wrong as stated for baseline parity. Parity criteria are expected to pass on the unmodified baseline. RED witnesses must target named instrumentation or optimization mutants (for example, removing the field predicate or restoring decoration in a clone), not the baseline itself.

No code, no new measurement, no plan change follows from this correction.

