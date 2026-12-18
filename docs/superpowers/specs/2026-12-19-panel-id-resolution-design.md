# Panel id resolution -- one resolver, one not-found contract

Tester #732 · 2026-12-19 · branch `fix/id-resolution-20261219` · base `aa3484e27` (main).
Human-approved rule (2026-12-19): "ids are resolved in one place -- the panel".

## 1. Problem

A group or task id the person types may be a full id or a unique prefix (CLI v2 spec §4 "Ids",
`docs/superpowers/specs/2026-10-21-cli-v2-design.md`; `skills/orca-control/SKILL.md`). Today the CLI resolves it:

- `resolveIds` (`src/commands/panelCommand.ts`) reads every group id (`GET group-ids`, O(groups) bytes) and, for a `task`
  positional, the group's **full view** (`GET groups/<id>`, measured 192 KB for one live group) only to list task ids;
- seven other call sites (`--group`, `--on`, `--replace`, `--derived-of`, `--requirement`, `--after`, `--continue`) repeat
  `resolveId(kind, given, await readGroupIds(...))` or resolve over the full view;
- a miss is the CLI's own refusal: envelope `status: 0`, code `id-not-found`, exit 1. Every other "does not exist" --
  `run show <unknown>`, a schedule, a plan-library entry -- is the panel's answer: `404 <kind>-not-found`, exit 2.

So "not found" has two contracts (#732), a task id costs a full view read, and the list can be stale (a group created
after the list was read).

## 2. Design

One panel helper, `resolveControlIds` (`src/panel/idResolution.ts`), answers one read route:

```
GET /api/control/resolve-ids?group=<given>[&task=<given>]
200 {schema: "orca-resolved-ids-v1", groupId, taskId?}
404 group-not-found   "no group \"<given>\""
404 task-not-found    "no task \"<given>\" in group <groupId>"
409 id-ambiguous      "<kind> \"<given>\" matches <n>: <id>, <id>, ..."   (at most 20 listed; "more than 20" beyond)
400 query-invalid     (no group parameter, a parameter given twice)
```

The CLI's one helper, `resolvePanelIds` (`src/commands/narrowReads.ts`), asks it and is the only place the CLI turns a
typed group or task id into a canonical one. Every former call site uses it. The CLI keeps sending canonical ids to the
real routes: a verb's payload, its `expectedRevision` read and its printed hints all need the canonical id anyway, and
moving prefix semantics into every route (and into stored command payloads) would spread the rule over ~60 routes.

### Invariants

1. **One resolver.** The panel's `resolveControlIds` is the only code that maps a typed group/task id to a stored one;
   the CLI has one caller-side helper, which only asks it (and, against an older panel, see §4).
2. **Exact match wins.** A stored id equal to the given text is the answer even when it is also a prefix of other ids.
3. **Ambiguity never guesses.** Two or more prefix matches (and no exact match) answer `409 id-ambiguous` naming the
   candidates; nothing is picked.
4. **One not-found shape.** Every "no such id" is the panel's `404 <kind>-not-found`, exit 2, its message naming the
   kind and the given text. A malformed argument (unknown flag, bad integer, missing positional) stays a local refusal,
   status 0, exit 1.
5. **Bounded cost.** Resolution is index lookups: `groups.id` is the primary key and `work_items(group_id, id)` is the
   primary key, so an exact lookup and a range scan `id >= ? AND id < ? || char(0x10FFFF)` `LIMIT 21` are O(log n + 21).
   No full group view, no summary, no id list is read to resolve an id.
6. **Tasks are work items of kind `task`.** The group view's task list is the plan's tasks, each with its `work_items`
   row (`controlViews.ts`); a `reconcile` work item is no task and is never a candidate.
7. **Text outside the id alphabet** (`idSchema`: `[A-Za-z0-9][A-Za-z0-9_.-]*`, at most 200) cannot prefix a stored id, so it
   is not-found without a query; an empty given is not-found, not "every group".

### Not-found contract, before and after

| Command | Before | After |
|---|---|---|
| `group show/brief no-such`, `requirement show no-such`, `proposal show no-such`, any `group` positional | status 0, `id-not-found`, exit 1 | 404 `group-not-found`, exit 2 |
| `task show g T99`, any `task` positional | status 0, `id-not-found`, exit 1 | 404 `task-not-found`, exit 2 |
| ambiguous group/task prefix | status 0, `id-ambiguous`, exit 1 | 409 `id-ambiguous`, exit 2 |
| `--group/--on/--replace/--derived-of/--requirement` naming no group | status 0, `id-not-found`, exit 1 | 404 `group-not-found`, exit 2 |
| `--after/--continue` naming no task | status 0, `id-not-found`, exit 1 | 404 `task-not-found`, exit 2 |
| `run show no-such` | 404 `run-not-found`, exit 2 | unchanged |
| schedule / plan-library entry / flow run not found | 404 `<kind>-not-found`, exit 2 | unchanged |

Why per-kind codes rather than one `id-not-found`: the per-kind codes already exist and are what the other reads
answer (`group-not-found` is answered by every group route, `run-not-found`, `schedule-not-found`,
`plan-library-entry-not-found`); one generic code would change those contracts too, while a script that wants "any
not-found" already has one test (`status == 404`, exit 2). Only `task-not-found` is new. `id-ambiguous` keeps its name
and moves from a local refusal to a panel answer.

Out of scope, unchanged: ids that are resolved inside an object already read (a plan-library version, a `plan` id, a flow
run, a requirement draft number) keep the CLI's `resolveId` / `id-not-found`; they are lookups in a document the CLI
holds, not stored ids. `run show <run> --group <other group>` keeps its local `run-not-found` (a membership mismatch
between two existing objects, CLI v2 spec correction 2026-11-29).

## 3. Performance

Before: a `group` positional costs `GET group-ids` (all ids); a `task` positional adds `GET groups/<id>` (the full view:
every task, run and checkpoint decoded and checked). After: one `GET resolve-ids` answering ~100 bytes from at most four
index lookups. A command that needs the full view for its own output (`task show`, `group show`) still reads it; the
saving there is the id list. Commands that did not need the view (`task retry`, `task cancel`, ... with a `task`
positional, `--after`) no longer read it at all. Measured numbers: §6.

## 4. Compatibility

- **Older panel, newer CLI** (the window between `orca release use` and `orca panel restart`): the route answers
  `404 route-not-found`. The CLI then resolves as before (id list, group view) -- the same fallback pattern
  `narrowReads.ts` already uses for `group-ids`, `revision` and `runs/:id/group`. The old contract (local `id-not-found`,
  exit 1) applies only there. The fallback is one function, deleted when old panels no longer matter.
- **Newer panel, older CLI**: `group-ids` and the group view are unchanged, so an old CLI keeps working.
- **Web**: always sends full ids; it reads `group-not-found` only from group routes. No change.
- **MCP**: runs the CLI in-process; its `isError` follows the exit code, so it changes exactly as the CLI does.

## 5. Writers

None. The route reads `groups` and `work_items`; nothing outside the repository is written.

## 6. Verification

- Panel route criteria over a real panel (exact, prefix, exact-beats-prefix, ambiguity, not-found for both kinds, a
  reconcile work item never matches, malformed query).
- CLI criteria: a `group` positional and a `task` positional are resolved by one `resolve-ids` read and no `group-ids` /
  group-view read; a 404 from it exits 2 with the panel's envelope; an older panel (`route-not-found`) falls back.
- End to end over a real socket panel: `orca group show no-such --json` and `orca group brief no-such` exit 2 with
  `group-not-found` naming the id.
- Each new branch has a named mutation shown to fail a criterion.
- Timing: see the implementation report (an isolated panel built from this branch; the live panel runs an older
  release and answers `route-not-found`, so live timings measure only the fallback).
