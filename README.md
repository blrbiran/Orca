# Orca

_Turn an idea into a reviewed task plan and a Git branch you can inspect._

Orca is a local Web panel for running coding tasks with Claude Code, Codex or OMP. You describe an idea, review the
task plan Orca proposes, start it, and inspect what each task did: the branch it landed on, the checks it ran, the
usage it spent, and the decisions it recorded. Use it for one task or for a group of tasks that depend on each other.

**Who it is for:** people who already use a coding-agent CLI and want tasks planned, budgeted, recorded and reviewed in
one place, on their own machine. The panel runs locally. Model calls use the accounts configured in your agent CLIs;
Git pushes and other external actions depend on the delivery and integrations you enable.

**[Run a sample task](#run-a-sample-task)** · [Empty panel smoke test](#first-run-the-panel) · [Contribute](CONTRIBUTING.md)

**How the pieces fit.** Orca needs **ccloop** (installed automatically from a pinned commit) to run a task.
**ccmem** (cross-session memory) and **SyncSkill** (frozen skill snapshots) are optional and work standalone.

| Piece | Role | Required? |
|---|---|---|
| **Orca** (this repository) | Schedules tasks, tracks budgets, records decisions in `.decisions/`, and serves the Web panel. | yes |
| **[ccloop](https://github.com/blrbiran/ccloop)** | Runs one task with Claude Code, Codex or OMP. Orca installs it from a pinned Git commit. | yes |
| **[ccmem](https://github.com/blrbiran/ccmem)** | Supplies cross-session memory and receives corrections and run outcomes when configured. | optional |
| **[SyncSkill](https://github.com/blrbiran/syncskill)** | Supplies a frozen skill snapshot for each task that requests one. | optional |

## Requirements

- macOS or Linux (`package.json` lists only `darwin` and `linux`).
- Node.js 22.13.1 or newer (the control store uses Node's built-in SQLite).
- git.
- To run real tasks, install and sign in to at least one agent CLI. Orca supports Claude Code (`claude`), Codex (`codex`),
  and oh-my-pi (`omp`). For OMP configuration and a sample installation entry, see [ccloop's OMP guide](https://github.com/blrbiran/ccloop/blob/main/docs/reference.md#oh-my-pi).

## Install

```sh
git clone https://github.com/blrbiran/Orca.git
cd Orca
npm ci                            # installs the exact ccloop pin from the lockfile
npm run build                     # compiles the CLI and builds the Web panel
```

Use the public Git checkout for this guide. The source manifest is `orca@0.1.0` and marked `private`.
[Git tags](https://github.com/blrbiran/Orca/tags) mark earlier snapshots. Record `git rev-parse HEAD` when reporting a result.

To get a global `orca` command, link the checkout:

```sh
npm link                          # puts orca on PATH (in the active node's global bin); npm unlink -g orca removes it
```

`bin/orca` uses `/usr/local/bin/node` when present and falls back to `node` on `PATH`. On Apple Silicon it skips an
Intel-only `/usr/local/bin/node` (Homebrew left by a migrated Mac) when `PATH` has a `node`. The service records the
Node executable used during `orca panel install`.

After updating a source checkout, run `npm ci` and `npm run build`. `orca status` identifies a stale Web bundle or a
ccloop build that differs from the lockfile. For a service running from the checkout, restart it to load the rebuilt
files. For a service using a release artifact, deploy the new build:

```sh
npm run build && orca release build && orca release use --artifact newest
```

`release use` snapshots the control store, switches the release and restarts a running panel on it (`--no-restart`
switches only). The `orca` command is always this checkout's build; until the panel runs the same build, `orca status`
says so (`service-code: this checkout's build ... is not deployed`) and a command that needs a route the panel lacks
says the panel runs a different Orca build. See [release commands](docs/cli.md#orca-release).
Without the link, run every command from the Orca checkout as

```sh
node_modules/.bin/tsx src/cli.ts <command> ...
```

(`npm run ledger -- <command> ...` is the same thing through npm.) `npm run build` (the root one, not only the `web`
one) compiles `dist/cli.js`; `orca panel install` needs it (see [Run the panel as a service](#run-the-panel-as-a-service)).

### Install over HTTPS

If Git asks for GitHub SSH credentials during `npm ci`, run the install with HTTPS for that command:

```sh
GIT_CONFIG_COUNT=1 \
  GIT_CONFIG_KEY_0=url.https://github.com/.insteadOf \
  GIT_CONFIG_VALUE_0=ssh://git@github.com/ npm ci
```

## Run a sample task

After `npm ci` in the source checkout, run the fixture on macOS or Linux with Node.js 22.13.1 or newer and Git:

```sh
npm test -- tests/control/sampleTask.test.ts
```

Orca's driver and Git run in a temporary repository with a simulated ccloop worker. Expect one passing test, a
successful `git diff --check main..orca/g`, and a diff adding `hello.txt` to the kept `orca/g` branch. The fixture
needs no agent login or running panel and cleans up its temporary repository. See the
[fixture source](tests/control/sampleTask.test.ts).

## First run: the panel

From the built source checkout, start an empty panel in a temporary home. This check needs no agent, model or project.
It does not use your usual Orca accounts or state.

```sh
demo=$(mktemp -d)
printf 'Demo home: %s\n' "$demo"
env -i HOME="$demo" PATH="$PATH" node dist/cli.js panel run --by you --port 0
# → orca-panel ready url=http://127.0.0.1:<assigned-port>
```

Keep that terminal open. From another terminal in the same checkout, set `demo` to the path printed above:

```sh
demo=/path/printed/above
state="$demo/.orca/control/panel"
env -i HOME="$demo" PATH="$PATH" node dist/cli.js status --control-state-dir "$state"
env -i HOME="$demo" PATH="$PATH" node dist/cli.js group list --control-state-dir "$state" --json
```

`status` exits 0 with `ok panel`, and `group list` returns `body.groups: []`. The service and agents-table warnings are
expected for this demo. Open the URL printed on startup and use the initial password from the printed path. Stop the
demo with Ctrl-C in the first terminal.

### Run one task with your agent

Create a throwaway Git repository, [configure the agents table](#1-agents-table-needed-to-run-any-work)
and an [estimator profile](#3-estimator-profile-needed-to-import-a-plan-or-open-a-requirement), add the repository to the
panel, then use **Requirements** to describe a one-file change and start it. When the group finishes, the task page shows
the checks, the usage and any failures. Successful work is on `orca/<groupId>`; the default delivery (`keep`) does not
merge it into the target branch or push it. Review that diff before merging it yourself. This workflow requires an
installed, logged-in agent and is separate from the no-model check above.

> Cost: a real task spends money on your agent account — planning and every run. `soft` budgets are settled
> after the fact, not prevented. See [Cost](#cost).

## What happens to your work

- An **idea** becomes a **requirement**; the requirement becomes a **group of tasks**; each task is one ccloop run, and a
  retry or continuation is another run.
- A finished repository task lands on **`orca/<groupId>`**. What happens next is the project's integration scheme; the
  default (`keep`) merges and pushes nothing.
- A **folder project** gets its finished work written into the folder. A **multi-directory project** groups 2–8 projects
  and lands each member by its own delivery.
- State, run copies and workspaces live under `$ORCA_CONTROL_DIR`; reviews and corrections you record go to
  `$ORCA_CORRECTIONS_DIR` (default `$HOME/.orca`). See [where state lives](#4-repositories-and-where-state-lives).

## Use Orca from an agent

For a running panel, load the [orca-control skill](skills/orca-control/SKILL.md). It covers the CLI and MCP entry points,
command receipts, revision conflicts and operations that require the owner. Start with read-only discovery.

```sh
orca project list --json
orca group list --fields groupId,state --json
```

Use an ID from the list with `orca group brief <group-id> --json`. Read `body.state`, counts and blocker information. When
`body.groupProblem` is present, its `next` commands describe the available next steps. Use `orca help group <action> --json`
for the installed command's options. Keep a write's `commandId` and read the group again to see whether the work has
finished. The skill explains how to retry an uncertain submission using its original request.

## How to read this README

- **People:** [Install](#install), then [First run](#first-run-the-panel), then [Configure](#configure) as you need it.
- **Agents developing Orca itself:** read [AGENTS.md](AGENTS.md) and [docs/handoff/handoff.md](docs/handoff/handoff.md) ([docs/handoff/reference.md](docs/handoff/reference.md) holds the conclusions by topic)
  first; this README does not replace them.
- Deep material lives in [docs/](docs/): the CLI reference is [docs/cli.md](docs/cli.md), panel operations and
  troubleshooting are [docs/troubleshooting.md](docs/troubleshooting.md).


## Configure

Use environment variables and command-line flags to point Orca at its agents, profiles and state. The panel also
saves preferences and project registrations under its own state directories.

### 1. Agents table (needed to run any work)

```sh
export ORCA_AGENTS_TABLE="$HOME/.orca/agents.json"
orca agent init     # asks ccloop which agents are installed and writes the table
orca agent show     # validates the table and prints each installation's default model; exit 1 if any entry is refused
```

- `orca agent init` writes to `$ORCA_AGENTS_TABLE` (default `$HOME/.orca/agents.json`). A new directory is created
  `0700` and a new file `0600`. An existing table is **never overwritten**: the new detection goes to
  `<table>.draft.json` and the difference is printed.
- The panel itself does not fall back to the default path: **`ORCA_AGENTS_TABLE` must be set when you start the
  panel**, or it starts without an execution port (see below).

#### After upgrading an agent CLI

The installation table records the CLI version, and ccloop refuses a mismatch as `agent-version-drift`. Orca records
the new version itself: when ccloop refuses a claim, start or resume with that drift, Orca has ccloop probe the
installation, writes the version it answers into the table (only that field; the previous file is kept as
`<table>.bak-auto`) and asks once more, so a group goes on under the new version. The Agents page refreshes the
versions when it loads and has a **Refresh versions** button; `orca agent refresh` does the same from a terminal
(exit 1 if a probe failed). A moved binary or a new agent is not a version change: for those, run `orca agent show`,
then `orca agent init` to detect the current installations. With an existing table, inspect `<table>.draft.json` and the printed differences. Preserve your existing
custom commands, configuration directories and defaults; back up the old table before deliberately replacing it with
reviewed values. Restart the panel to load the new table. Do not delete the only copy of your configuration.

#### Agent kinds and the installation table

The table is JSON of schema `ccloop-agents-table-v1`: `{ "schema": ..., "installations": { "<id>": { ... } } }`, one
entry per installed CLI, keyed by an id (letters, digits, `_`, `.`, `-`; it must start with a letter or digit). Orca does not
define the entry's shape: ccloop checks it (the fields below are from ccloop at the commit Orca pins, `src/agents/`),
and `orca agent show` runs that check. Every field is required; an unknown field is refused.

| Field | Kinds | Rule |
|---|---|---|
| `kind` | all | `claude`, `codex` or `omp` |
| `command` | all | array; the first element is an **absolute** path to the executable. `claude` and `codex` accept further arguments; `omp` accepts exactly one element |
| `version` | all | the CLI's version string, as detected; see "After upgrading an agent CLI" |
| `configDir` | all | an absolute path, or `null` |
| `timeoutMs` | all | positive integer |
| `killGraceMs` | all | integer 0 to 60000 |
| `sandbox` | `codex` | `read-only` or `workspace-write` |
| `budgetMode` | `codex` | only `soft` |
| `defaultModel` | `omp` | `<provider>/<model>` |
| `profile` | `omp` | `null`, or a profile name; a non-null `profile` together with a non-null `configDir` is refused |

`claude` has no extra fields. The file and its directory must belong to you and must not be group- or world-writable,
the file must be a regular file (not a symlink) at its own real path, and at most 1 MiB. Minimal entries, with
placeholder paths (let `orca agent init` fill `version`, and prefer its output to hand-writing: for `claude` it also
adds isolation arguments to `command` that these minimal examples leave out):

```json
{
  "schema": "ccloop-agents-table-v1",
  "installations": {
    "claude": { "kind": "claude", "command": ["<absolute-path-to-claude>"], "version": "<detected-version>",
                "configDir": null, "timeoutMs": 1800000, "killGraceMs": 5000 },
    "codex":  { "kind": "codex", "command": ["<absolute-path-to-codex>"], "version": "<detected-version>",
                "configDir": null, "timeoutMs": 1800000, "killGraceMs": 5000,
                "sandbox": "workspace-write", "budgetMode": "soft" },
    "omp":    { "kind": "omp", "command": ["<absolute-path-to-omp>"], "version": "<detected-version>",
                "configDir": null, "timeoutMs": 1800000, "killGraceMs": 5000,
                "profile": null, "defaultModel": "<provider>/<model>" }
  }
}
```

What each kind can do in Orca today: loop work runs on all three. Frozen task skills work on all three (see
[Optional integrations](#6-optional-integrations)). Clarifying and splitting a requirement run as one
**single call** with tools off, on all three kinds. `claude`, and `omp` for a model whose catalog row carries an output
cap, run it in either estimate mode. `codex` cannot cap a call's output, so its single call runs in soft estimate mode
only (`--estimate-mode soft`): the output is checked after the call, and any overrun is booked and shown on the run.
Strict estimate mode still refuses `codex` (`single-call-unavailable`).

#### Third-party models

`codex` and `omp` pointed at a non-native provider (a model their vendor does not ship) may not follow the plan phase's
JSON-only instructions. Such a run fails with a `*-result-invalid` code (for example `codex-result-invalid`), shown on
the run with its explanation; retrying the same model usually fails the same way. Use the agent's native model for
that work, or, when the run did save its output, **Verify saved results** on the failed run instead of re-running it.

### 2. ccloop

| `ORCA_CCLOOP_BIN` | Meaning |
|---|---|
| unset | use the ccloop package `npm install` put in `node_modules` (the normal case) |
| an absolute path | use that ccloop build's `dist/cli.js` instead |
| empty string | no execution port: the panel serves reads only |

The panel can start work only when it has **both** a ccloop and `ORCA_AGENTS_TABLE`. With either missing it still
starts, still shows recovery and evidence, and refuses to start work with `control-port-unconfigured`.

### 3. Estimator profile (needed to import a plan or open a requirement)

Two flags go together, both or neither:

```
--estimator-profile <profileId> --estimate-mode strict|soft
```

plus one or more `--profile <snapshot.json>` files that define that profile. Without them the panel starts, but
cannot import a plan or turn a requirement into tasks. The names are older than what they do now: the profile is the
panel's default single-call profile (clarify, split, the requirement review) and the default binding at confirm, and the
mode is the default budget mode. No model call prices a group any more (see [Task control](#task-control)).

A profile snapshot is a JSON file of schema `orca-execution-profile-snapshot-v2`. **No Orca command generates it
today**; you write it by hand. A minimal one, the shape the live acceptance script
`scripts/live-panel-http-acceptance.ts` uses:

```json
{
  "schema": "orca-execution-profile-snapshot-v2",
  "profile": {
    "profileId": "all",
    "allowedWorkKinds": ["budget-estimate", "goal-review", "handoff", "task"],
    "contextTokenizer": null,
    "workMaxOutputTokens": 1000,
    "capabilities": {
      "usageObservation": "phase-end",
      "budgetEnforcement": "soft",
      "contextObservation": "unavailable",
      "handoffControl": "durable",
      "handoffExecution": "mechanical-in-run-v1",
      "contextWindowTokens": null,
      "requestBoundProof": null
    },
    "estimatorPreflight": {
      "instructionVersion": "1",
      "schemaVersion": "budget-estimate-v1",
      "maxOutputTokens": 64000,
      "framingTokenOverhead": 17,
      "tokenizer": { "kind": "utf8-upper-bound", "numerator": 2, "denominator": 3, "proofRef": "proof" }
    }
  },
  "resolved": {
    "proofDocumentContentHashes": ["cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc"],
    "tokenizerArtifactHashes": [],
    "secretValueHashes": []
  }
}
```

With `"contextWindowTokens": null` the profile declares no window, and Orca uses the window ccloop reports for the
selected agent (claude, omp and codex report one). Use it with `--estimator-profile all --estimate-mode soft`. In
`soft` mode an overrun is settled after the fact, not prevented.

#### A worker profile that hands off on context (#644 round eight)

`docs/examples/profiles/worker-context-realtime.json` is the sample above with context observation on:
`"contextObservation": "realtime"`, `"contextTokenizer": {"tokenizerId": "provider-reported", "tokenizerVersion":
"ccloop-context-usage-v1"}`, a declared numeric `"contextWindowTokens"` (confirm refuses a threshold under a profile
that observes context but declares no window: `execution-policy-unrepresentable`, `context-window-undeclared`), and a
`context` tokenizer artifact hash: the sha256 of the canonical JSON bytes of the measure string, i.e.
`sha256("\"ccloop-context-usage-v1\"")` = `622dffdc88e81427fcbdc7cf773b415e7f361094a23f220992a497f7c7fdcc90`. Confirm a
group with `--worker-profile worker-context-realtime --handoff-at-context-tokens <n>`: when the current agent call's
provider-reported input reaches `n`, the run hands off with reason `context` and its task continues from the hand-off
(at most 3 times in a row, then it is held as `context-continuations-exhausted`). Add it as a **new** profile file
beside your existing one: changing an existing file's capabilities refuses every group bound to it `profile-changed`.

#### What a profile binds, and what you may edit

Every field of `estimatorPreflight` is optional, the block itself may be left out, and none of it binds anything.
`instructionVersion` and `schemaVersion` are read by nothing. `maxOutputTokens`,
`framingTokenOverhead` and `tokenizer` are taken from the file when present, else Orca's defaults: 64000, **12000** (the
measured framing of a real profile; the sample above sets 17) and the utf8 upper bound 2/3 with `proofRef` `"proof"`.
Leaving the block out means all defaults; `"estimatorPreflight": null` turns single calls off for the profile (a
requirement is refused `agent-selection-rejected`, reason `preflight-unavailable`). The secret value hashes do not bind either; a panel start
notes once on stderr when they changed since the last start.

What groups and runs are bound to is the rest: `profileId`, `allowedWorkKinds`, `capabilities`,
`contextTokenizer` (and its `context` tokenizer artifact hash), `workMaxOutputTokens` and the proof document hashes.
Change any of those and every group bound to the file is refused `profile-changed` after the next panel start; edit
the estimator preflight or a secret freely.

**Upgrading from an Orca that hashed the whole file.** Groups bound before this rule keep resolving because each panel
start records the loaded file's old whole-file hash beside its new one in the control database. That rescue only works
if the file is byte for byte what those groups were bound to at the **first start of this version**: do not edit any
`--profile` file before that first start (edit it freely afterwards). Each start that has something new to record first
takes one copy `control.sqlite.bak.<epoch ms>` (mode 0600) beside the database; Orca never removes these copies.

### 4. Repositories and where state lives

- **Projects.** With no `--repo` and no `--root`, the panel runs in *file mode*: its projects are the list in
  `$HOME/.orca/projects.json` (`$ORCA_PROJECTS_FILE` overrides the path):
  `{ "version": 1, "projects": [{ "id", "name", "path", "kind"?: "repo" | "dir", "plans"?: [...] }], "multiDirProjects"?: [{ "id", "name", "dirs": [...] }] }`.
  A missing file is an empty list. In the UI you can **add** a project (a name and the absolute path of a git repository's
  top-level directory), **rename** one, and **Group several projects** into a multi-directory project. **Remove
  project** (or `orca project remove <id> --as-person`, an owner's act) takes a project out of the file, also one whose
  folder is gone: it is refused (`project-has-groups`, with the counts) while the project has groups that are not
  archived, and `--archive-groups` (on the Web, the second confirmation) archives them first. Nothing on disk is deleted
  and archived groups stay readable; re-adding the project under the same name reattaches them. Removing a mounted
  project, changing a path by hand, or adding a member's new path needs a restart; the panel names such pending changes. A
  hand edit that adds a project or changes a name applies without a restart; a file broken while the panel runs keeps
  the last good list, and one broken at start is refused (`projects-file-invalid`). In file mode the control state
  defaults to `$ORCA_CONTROL_DIR/panel` (or the file's `controlStateDir`), so `--control-state-dir` is not needed.
- **Folder projects.** A **folder project** is a directory registered by hand while the panel is stopped:
  `{ "id": "...", "name": "...", "path": "/abs/folder", "kind": "dir" }`. It need not be a git repository. Orca keeps
  its work in a private bare vault under `$ORCA_VAULT_DIR` (default `$HOME/.orca/vault`), commits there, and writes a
  group's finished work into the folder file by file. An installed service does not capture `ORCA_VAULT_DIR`, so it uses
  the default vault path. A folder project takes requirements and flows only: plan import
  is refused (`dir-project-plan-import-unsupported`), as are debug opens, and it has no integration scheme (delivery is
  the folder placement, `dir-group-delivery-fixed`). A requirement opened on a missing folder is refused
  (`dir-folder-missing`).
- **Multi-directory projects.** **Group several projects** makes a multi-directory project of 2–8 single projects, in
  an order you set; the first is the **primary** and keeps the group's decisions. Two members may not be the same
  directory or nest inside one another. A multi project takes requirements only: plan import, flow starts and debug
  opens are refused (`multi-dir-plan-import-unsupported`, `flow-project-multi-dir-unsupported`,
  `debug-multi-dir-unsupported`). Its settings live on its member projects. Delivery is frozen at split acceptance,
  per member: a folder member is written into its folder, a repository member uses that project's integration default,
  and `push-branch`/`github-pr` is refused (`multi-dir-delivery-unsupported`). Continuation and saved-result recovery
  are blocked on a multi group (`multi-dir-continuation-unsupported`, `multi-dir-recovery-unsupported`).
- `--repo <key>=<path-to-repo>` is the alternative: it registers a repository on the command line. Repeatable. With `--repo`
  (or `--root`) **projects are fixed at launch**, the UI cannot add or rename any (the server answers
  `projects-from-command-line`), and `--projects-file` together with `--repo`/`--root` is refused. To add one, restart the
  panel. A `--repo` project is always a repository: folder and multi-directory projects exist only in file mode. An
  installed service started with `--repo` is in this mode too: run `orca panel install` again without `--repo`
  to get file mode. That moves the panel to a different control store: with one `--repo` it was
  `$ORCA_CONTROL_DIR/<repo key encoded as in "Plans for Task control">`, in file mode it is `$ORCA_CONTROL_DIR/panel`, which starts
  empty. To keep the old store, point `controlStateDir` in `projects.json` (or `--control-state-dir`, which wins over it) at the
  old directory, and give the project the same `id` as the old `--repo` key, because the control repository id is derived from
  the id by the same encoding. A project id must match `[a-z0-9_]` then `[a-z0-9._-]*` ending in `[a-z0-9_]`, so a key with
  capitals cannot be reused.
- Control state (a SQLite store, plus run copies and workspaces beside it) lives under `$ORCA_CONTROL_DIR`
  (default `$HOME/.orca/control/<repo key>` with one `--repo`). With more than one `--repo` there is no single key to name it
  after, so you must also pass `--control-state-dir <path>`.
  Orca copies the store itself before every step that may need undoing: a release switch (`orca release use`), a
  schema migration at startup, a profile carry-over. Each copy is a verified snapshot with a manifest saying why it was
  taken; `orca store list` shows them and `orca store restore --from <file>` puts one back. It keeps the three newest
  and the last two release switches. Older Orca builds can refuse the upgraded store with `control-schema-unsupported`
  (the rollback hint `orca release use` prints names the snapshot to restore). You do not need to copy the store before
  an upgrade; `orca store backup --name <name>` makes a copy Orca never removes.
- Decisions and Metrics read the `.decisions/` ledgers of every `--repo`, plus every repository found under
  `--root <dir>` if you pass it.
- Reviews and corrections you record in the panel go to `$ORCA_CORRECTIONS_DIR` (default `$HOME/.orca`).
- `--no-control` starts the panel without the task control plane (decisions, metrics, chains and memory only).

### 5. Plans for Task control (optional)

You can reach tasks two ways:

1. **From an idea**, in the Requirements section. No plan file is needed.
2. **From a plan file** you wrote, registered at launch with `--plan <planId>=<repoId>=<path-to-plan.json>`. The
   panel only ever reads plans named on its command line.

`<repoId>` is **not** the `<key>` you gave `--repo` (in file mode, the project's `id`); it is that key encoded as `<key>-<first 8 hex of sha256(key)>`.
To compute it:

```sh
K=<key> node -e 'const k=process.env.K,r=k.replace(/[^a-zA-Z0-9._-]+/g,"-").replace(/^[^a-zA-Z0-9]+/,"").slice(0,60),h=require("crypto").createHash("sha256").update(k).digest("hex").slice(0,8);console.log(r?r+"-"+h:"repo-"+h)'
```

The plan file uses the schema described in [docs/cli.md](docs/cli.md#the-plan-files-shape). **Import plan** accepts it
only when all of these hold; otherwise it refuses with every problem it can see, one per line, in the import form:

- `targetRepo` is the repository the plan is registered for;
- the plan has a `goal`;
- the plan has at least one `successConditions` entry, and no two are identical;
- every task has a `targetVersion` that is a positive integer (write `1` unless you mean otherwise);
- no task lists a dependency twice or depends on a task that is not in the plan;
- every task's `contract` file is valid JSON in ccloop's contract format, or its `loop` block is valid.

A task may give a `loop` block instead of a `contract` file:

```json
{
  "targetRepo": "<path-to-repo>",
  "ccloopBin": "<path-to-orca>/node_modules/ccloop/dist/cli.js",
  "runsDir": "<a directory outside the repo>",
  "workBranch": "orca/unused",
  "policy": "local-merge",
  "ledgerMode": "out-of-repo",
  "goal": "What the whole group should achieve",
  "successConditions": ["How you will know it did"],
  "tasks": [
    {
      "taskId": "a",
      "dependsOn": [],
      "targetVersion": 1,
      "loop": {
        "plan": "standard",
        "goal": "Create answer.txt containing 42",
        "successCondition": "answer.txt holds exactly 42 and a newline",
        "targetPaths": ["answer.txt"],
        "checks": ["test \"$(cat answer.txt)\" = 42"]
      }
    }
  ]
}
```

The import form uses registered plans for the selected project; if several exist, choose one. In **All projects**, explicitly choose the target repository before importing. A folder project or a multi-directory project refuses an imported plan (`dir-project-plan-import-unsupported`, `multi-dir-plan-import-unsupported`): those reach tasks through a requirement (and a folder project also through a flow).

### 6. Optional integrations

| Variable | Effect |
|---|---|
| `ORCA_CCMEM_BIN` = absolute path to `ccmem` | Enables the **Memory** view and the memory bundle for new runs. With task control enabled, it also enables correction and run-outcome writeback by default. See [Memory](#memory) for the writer flags. |
| `ORCA_SYNCSKILL_BIN` = absolute path to `syncskill` | lets a loop task declare `"skills": {"profile": "<name>"}` or `"skills": {"names": ["<skill>", ...]}`. Frozen task skills work with **Claude, Codex and OMP** installations. Other agent kinds are refused (`skills-unsupported-agent`); frozen task skills play no part in clarification or estimation. Unset: Orca never starts syncskill. |

**Orca Studio.** For shared retesting, review the branch Orca already produced and publish it to a Git remote the team
can read. Give Studio the repository, branch, exact commit SHA, and check commands so the team can retest that commit.

## Start the panel

The [first-run block](#first-run-the-panel) is the smallest way to start a panel. A real working setup adds the agents
table, an estimator profile and your projects (the three sections above). An example launch script (`<...>` is yours to
fill in):

```sh
#!/bin/sh
cd <path-to-orca>
export ORCA_AGENTS_TABLE="$HOME/.orca/agents.json"
# export ORCA_CCMEM_BIN=<absolute-path-to-ccmem>          # optional
# export ORCA_SYNCSKILL_BIN=<absolute-path-to-syncskill>  # optional
exec node_modules/.bin/tsx src/cli.ts panel \
  --by <you> \
  --port 7777 \
  --profile <path-to-profile.json> \
  --estimator-profile all --estimate-mode soft
  # --repo <key>=<path-to-repo>                            # instead of the UI's project list: fixes the projects at launch
  # --plan <planId>=<repoId>=<path-to-plan.json>          # optional, see "Plans for Task control"
```

As written it runs in file mode (see [Repositories](#4-repositories-and-where-state-lives)): add your projects in the UI.

- `--by <who>` is required: every review and correction is stamped with it.
- `--port` defaults to `0` (a random free port).
- On success it prints one line on stdout, `orca-panel ready url=http://127.0.0.1:7777`, and on stderr
  tells you to open the URL and log in. The page carries no credential.
- A refusal prints `rejected: <code>: <why>` and exits.
- If it says `control plane mounted with no execution port`, see [ccloop](#2-ccloop).
- Stop it with Ctrl-C. It drains before exiting; a second Ctrl-C exits at once, and the next start may then have to
  recover first.

### Run the panel as a service

`orca panel <args>` is the same command as `orca panel run <args>` and runs in your terminal. To keep the panel running
without one, use the service commands (`orca panel ...`, from `src/cli.ts`):

| Command | What it does |
|---|---|
| `install [--dry-run] <panel run args>` | Records the args, and the `ORCA_*` path variables of your shell that the service needs (`ORCA_AGENTS_TABLE`, `ORCA_CCLOOP_BIN`, `ORCA_CCMEM_BIN`, `ORCA_SYNCSKILL_BIN`, `ORCA_CONTROL_DIR`, `ORCA_CORRECTIONS_DIR`, `ORCA_PROJECTS_FILE`, `SYNCSKILL_DIR`, `CCMEM_DATA_ROOT`), in `~/.orca/panel/service.json`, and installs a per-user service: a launchd LaunchAgent on macOS, a systemd user unit on Linux. `--dry-run` prints the files and runs nothing. |
| `start [--detach]` | Starts that service. Without a service manager it refuses unless you pass `--detach`, which starts a plain process that neither restarts after a crash nor survives a reboot. |
| `stop`, `restart`, `uninstall` | Drive the service. `restart` rewrites the service files from the recorded `service.json`; it does not pick up new args or variables. |
| `status` | The manager's view plus a real request to the panel. Exit 0 only if the panel answered; refuses with `service-not-installed` if nothing is installed. |
| `logs [-f] [-n <lines>]` | The panel's log files (macOS, detached) or its journal (Linux). Default 200 lines. |

Things the install checks: the service runs `node dist/cli.js`, so run `npm run build` first (`service-dist-missing`, or
`service-dist-stale` when a `src/**/*.ts` file is newer than `dist/cli.js`); every path in `--repo`, `--root`, `--profile`, `--plan`,
`--projects-file`, `--control-state-dir` and `--dist`, and every captured variable, must be absolute
(`service-path-not-absolute`); `--service` is added by Orca, leave it out; the args are checked with the panel's own parser.
To change args or variables, run `install` again (it is safe to repeat). Under launchd or systemd, `install`, `start` and `restart` wait until the panel answers
and say so, or exit 1. These commands change your running system, so a coding agent should ask you before running them.

### Logging in

The first start creates an owner named after `--by` and writes its initial password to
`$ORCA_CONTROL_DIR/initial-password` (default `$HOME/.orca/control/initial-password`); stderr names the file with
the line `orca-panel: initial password for <name> written to <path>`. Under `orca panel install`, that line is in
the service's log (`orca panel logs`). Log in with it and the panel asks you to choose your own password (at least 12
characters) before anything else; the file is deleted once you have. Add more people from the account menu in the
page (owners only) or with `orca user add <name> [--role owner|member]` in a terminal, which reads the password
twice from the TTY. Run `orca user` with the same `ORCA_CONTROL_DIR` as the panel (`orca panel install --dry-run`
shows the service's environment), or it opens a different accounts store; it prints the path it opened. A session
lasts `--session-days` (1-30, default 15) and is refreshed while you use the page; `orca user passwd <name>` resets a
forgotten password. Members can use ordinary task controls. Owners handle human-only actions: group limits, spend
caps, the usage calendar, integration choices, conservative unknown-usage settlement and installation updates. The
page shows members the relevant values; a member's new requirement gets the default limit.

## The sections

The sidebar has **Overview**, **Requirements**, **Task control**, **Board**, **Decisions**, **Memory**, **Metrics**,
**Global settings** and **Project settings**, plus **Continuous improvement (advanced)** when it is enabled. It keeps
the selected project visible across sections. The active section is in the URL hash. Language and theme switches are in
the sidebar.

```
 idea ──> Requirements ──accept──> Task control ──runs──> branch orca/<groupId> ──> delivery (default: you merge)
                                        │
                                        ├── Board: every group's column, plus flow runs
                                        └── choices agents record ──> Decisions ──> Metrics
 Memory: read-only, across everything        Continuous improvement: Orca development, unrelated to groups
```

| Section | What it is for |
|---|---|
| Overview | Open the selected project's next actions and groups. |
| Requirements | From an idea to a set of tasks, with a model. |
| Task control | Budget, configure, start and watch groups of tasks. |
| Board | Every group as a card in a column, plus flow runs. |
| Decisions | Review the decisions agents recorded. |
| Memory | Read ccmem's memory (read-only). |
| Metrics | Correction rate, repair rate, review coverage. |
| Continuous improvement (advanced) | Unattended Claude Code sessions that develop Orca itself; hidden by default in Global settings. An active chain still shows its status and stop control. A `#chains` link remains available. |
| Global settings | Agent preferences, installation review, usage caps and advanced navigation preference. |
| Project settings | Workspace, integration, checks, flow settings, schedules and the plan library for the selected project. |

### Requirements

Clarification and splitting each run as one **single call** with tools off. Claude, and OMP for a model
whose catalog row carries an output cap, run them in either mode (`--estimate-mode`). Codex cannot cap a call's
output, so it runs them only when the panel uses `--estimate-mode soft`: each call's output is checked after the call, and an overrun is
booked at the observed usage and shown on the call's run row. With `--estimate-mode strict` the server refuses a Codex
selection (`agent-selection-rejected`, reason `single-call-unavailable`), and it refuses an OMP model without an output
cap in its catalog, or an OpenRouter one, in either mode. Then pick another agent, or write a plan using the
[Plans for Task control](#5-plans-for-task-control-optional) example and import it in **Task control**. A default
selection is also resolved by the server, so ensure your default can run single calls in the panel's mode.

1. Pick a project (a repository, a folder project, or a multi-directory project), type the idea, set a token limit, the
   content language and the agent, and press **Start clarifying**. This creates a group in state `clarifying`.
2. The model asks questions in rounds; each comes with a recommended answer and why. Accept the recommendation or
   write your own, and send. The panel shows the current understanding: statement, acceptance criteria, glossary,
   decisions, open branches.
3. When you agree (**We agree**), the model drafts a **split** into tasks: titles, loop plans, target paths, checks,
   dependencies and layers. Send it back with feedback, or **Accept this split**.
4. Accepting turns the **same group** into a `draft` group with those tasks; it now appears in Task control. The
   requirement document is committed as `.orca/requirements/<date>-<slug>.md` onto the branch `orca/<groupId>` (for a
   folder project, into its vault; a multi group exports it to its primary); the group starts only once that commit
   exists. **Go to task preparation** opens that exact group for review; acceptance does not confirm or start it.

Each model call is counted against the requirement's token limit. When the next call does not fit, it stops and asks
you to raise the limit.

### Task control

Quick start: select the target project, import a registered plan (or accept a requirement split), review the task goals,
acceptance, budgets, workspace and integration, choose the agents/models, **Confirm task plan**, then **Start**. Confirmation freezes the selection; choose
agents before confirming. The driver schedules eligible tasks and their dependencies automatically within the group.
You do not need to start each task separately. Watch the dependency graph and open a task for activity and evidence.

Groups come from an accepted requirement or from an imported plan (**Import plan**); a folder or multi-directory
project only from a requirement. For each group you can:

- **Budget:** see the proposal (per task and a group reserve) and the forecast: what a task of this repository usually
  costs (median and mean of its finished tasks) and what this group is expected to need; no model call prices a group.
  Set the numbers yourself, set a group limit (a limit below the forecast is warned about, never refused) and optional
  explicit token policy, then **Confirm task plan**. When tasks park at the group limit, the raise the panel names
  covers the larger of the parked tasks and the group's forecast, and says which. A token ceiling is not
  implied by a spend cap or an unknown usage reading.
- **Agents and profiles:** choose Agent role overrides for worker and reconcile, with per-task worker
  overrides. Choose profile bindings for worker, handoff and goal review. Global settings holds Agent preferences;
  Project settings holds project defaults. Review the effective Agent selection and profile bindings before confirmation.
  Installation changes have separate observe, preview and owner apply steps.
- **Change plan** for a task: its loop plan — `standard`, `bugfix` (red test first), `refactor` (no behaviour
  change), `design` (a document is the deliverable), `investigate` (findings to a report only) — and its inputs: goal,
  done-when, paths it may change, check commands, non-goals, relevant docs, paths it must not change, a file limit,
  its budget, and its skills.
- **Labels** per task, and a filter by label.
- **Execution controls:** **Pause new tasks** stops future dispatch while running work continues; **Continue execution**
  resumes dispatch. **Save progress and stop** requests a safe handoff. **Stopping** means it is still settling;
  **Stopped** is shown only after authoritative stop facts, and does not mean every task is complete or recoverable.
  Continuable, retryable and unresolved work are shown separately.
- **Watch:** a dependency graph, each task's status and progress, each run's phase, state, usage and evidence (which
  you can list and download), handoff requests, and — for a run whose ccloop records one — a live
  **Transcript** of each agent call as it streams, with its size and whether it is still live or finished. A ccloop
  that records no transcript says so instead. Recording stops at 128 MiB per call; an oversized or unterminated line
  is kept as a single marker line.
- **Git:** each task runs in its own git worktree (default) or a private clone, selectable per repository; each
  finished task lands on `orca/<groupId>` as one commit, `<taskId>: <goal>` (its attempt is kept under
  `refs/orca/runs/<runId>`; undo a task with a plain `git revert`). What happens to that branch is the project's integration
  scheme — default `keep` merges and pushes nothing (see
  [Safety](#safety-what-orca-will-and-will-not-do)). In a multi-directory group this lands per member by its frozen
  delivery, and a folder member is written into its folder.
- **Recovery:** after a crash the panel reconciles before it accepts connections; anything it cannot settle is shown
  as a blocker, and it will not start new runs until recovery is observed.

#### Group states

A group's `state` is one of seven values (the server's group summary). From the panel, a group moves as follows; the control store's direct API (`createGroup`, `putWork`) also writes `draft` and `ready`.

| State | Meaning, and what moves a group there |
|---|---|
| `clarifying` | A requirement still being clarified and split. Created by **Start clarifying**; accepting the split leaves it. |
| `draft` | Tasks exist but the plan is not confirmed. Accepting a split, or **Import plan**, creates it; changing a confirmed proposal's budget or selection reopens it. |
| `ready` | The plan is confirmed (**Confirm task plan**). **Start** is accepted only in this state. |
| `running` | Set by the control store's direct claim, continuation and retry paths, and when a handoff checkpoint settles on a group that is not stopped. A Web Start's first claim does not set it (see below). |
| `review` | Set when a run's checkpoint is committed, unless the group is `blocked`. It does not stop dispatch: `ready`, `running` and `review` all accept new runs. |
| `blocked` | A plan group whose run used more than its grant on some dimension. A later checkpoint does not clear it; **Retry task** moves it back to `running`. |
| `done` | Moves here automatically after the tasks are delivered and the required group acceptance is satisfied. A controller review group can also complete after its verdict is recorded. |

A Web **Start** only queues a start wake and marks the task, so the group keeps state `ready` while its first run executes.
The summary therefore carries `executionPending` (an undelivered start, no-start, resume or continuation wake, an active run, or a
task that is running, active, starting, start-unknown, held or continuing), and the panel hides **Start** while it is true. Read `state` together
with it.

Stopping is separate from `state`. A group can also carry a stop intent: `stopMode` is `pause`, `shutdown` or `handoff`, and
`stopState` is `paused`, `handoff-pending`, `handoff-partial`, `handoff-unresolved` or `handoff-complete` (both `null` when
none). **Start** is refused with `stop-mode-conflict` while an intent exists.

The group and requirement cards have **More actions** for exact details, archive or unarchive, and copying the group id.
Archiving preserves records; it is refused while work or a stop is still in flight.

Completed groups open **Results** by default, including when no explanation was saved. To open an individual task,
select it in **Progress**, then choose **Results**; its controls and unfinished inputs stay mounted across region
changes. **Runs and evidence** retains the original permission-checked evidence downloads.

For a multi-directory group, **Results** also carries **Directories and landing**: each member's kind and delivery,
whether its work landed, and the group's one landing state. Landing is due once per driver round after integration;
it writes the whole plan to a journal, publishes it in member order, and never reverts a partial landing. When it
stops, the region gives the reason and the two answers a person can give: **Retry the rest** and **Mark resolved**. A
folder member whose folder changed or became unwritable has its own answers: **Take folder**, **Recheck**, and, when
files were withheld, **Withhold**. A single folder group's **Folder placement** region offers the same three folder
answers.

Results distinguish task acceptance, execution, actual controller verification, the Agent's explanation, goal review
and Git delivery. Missing or invalid explanation does not change a successful task's outcome. Verification says
`not-run`, `in-progress`, `passed`, `failed` or `unavailable` only from admitted controller evidence; an Agent's claim
is labelled as an explanation. A newer current attempt can have no saved report; older attempts and predecessor runs
remain explicitly saved history and never fill the current explanation. An unknown current attempt stays unknown.

Saved outputs show their run, generation, execution, attempt and immutable snapshot/observation/capture revision.
They contain the bytes captured during execution, not the current worktree or HEAD. Later verifier observations
reuse the original snapshot. Preview treats HTML, scripts, links and images as inert text. Binary and too-large text
may still offer **Download saved output** when authorized; downloads preserve the saved bytes and use the server's
output ID as the attachment name. Refused or unsafe outputs offer no invented content. Only an active Results pane
polls the saved read model; hiding it or changing account/project/epoch retires pending reads and downloads. These
reads do not call an Agent, summarize, backfill or reconstruct missing historical work.

The installed ccloop is the commit pinned in `package.json` (`npm run verify:ccloop-pin` checks it). An old peer reports source `unsupported` with missing explanation while
ordinary task execution continues. Live saved results require a paired ccloop build with the optional result channel;
local feature verification does not publish that build, repin the package, or change a running service. Publishing
the paired producer and deliberately repinning/restarting remain separate release steps.

On a failed run, **Runs and evidence** shows the recorded phase, a typed cause when saved producer evidence proves
one, and an explicit unknown cause otherwise. It keeps the raw code, run id and attempt. A decode failure is not a
token diagnosis. Open the permission-checked evidence list and the recent Activity window; the window contains the
newest 200 run entries displayed oldest to newest, not the full history. A valid run with no entries shows an empty
history; a missing run or damaged response shows an error. **Verify saved results** appears only after its separate
eligibility read accepts the source; it skips execution but validation and verification may still use a model. Ordinary
retry and recovery remain separate actions and only appear when their current server facts allow them.

Each run invokes ccloop, and **runs cost money** (see [Cost](#cost)). A task can have multiple runs after a retry or continuation.

### Board

The board is the whole queue at a glance: every group is a card in the column the server's summary puts it in —
**Clarifying**, **Awaiting confirmation**, **Queued**, **Running**, **Needs you**, **Done** — and **Archived** cards
show with a toggle. A card carries its goal, tokens used against its limit, decisions waiting for review, a failed
task's cause, and badges for a flow's template, a schedule, or the run's token pool. Dragging is deliberately weak:
only **pause**, **resume**, **archive** and **unarchive** send a command; any other drop is refused on the page and the
card stays where the summary puts it. The **Board** / **Group graph** switch draws the person's edges between groups
instead of columns.

**Flows** live here. **Start a flow** chooses one of the built-in templates this install ships (`flows/builtin/`), a
folder, and that template's parameters; a field left alone takes the project preset, then the global preset, then the
template's default, and a start with nobody to answer takes those defaults and records them as decisions. The folder
must be a registered folder project (`flow-dir-unregistered` otherwise). A flow run has its own page: its steps and
executions, each execution's output, the decisions it made, messages and feedback on the whole run, re-run plans (the
model proposes which steps to skip), the run's token pool, and effect records with **Enact** / **Discard**. An
irreversible step always asks for a confirm card in this version; an external step runs with a flag unless its settings
raise it to confirm, and a run started by a schedule waits for you before either. **Pause** is any signed-in person's;
**resume**, answers, re-runs, effects and raising the pool are the panel owner's. A **Note for the step** applies to the
next attempt only or to every remaining attempt; the child group stops at a phase boundary and continues with the
note. The tool rules ccloop held for each call are listed with their status: enforced, detected, recorded-only or
refused.

### Decisions

The unreviewed high-tier decisions agents recorded in the `.decisions/` ledgers of your repositories, filterable by
kind, scope and repository. Open one to read what was chosen, why, and what was rejected, then:

- **Agree** marks it reviewed (it counts toward review coverage).
- **Correct** records a correction (`wrong`, `not_my_taste`, `stale`). It does **not** edit the ledger; closing a
  correction is `orca dev correct --close` ([docs/cli.md](docs/cli.md#orca-dev-correct)).

### Memory

A read-only view of ccmem: global and project memory for a chosen repository, with search. Needs `ORCA_CCMEM_BIN`.
Nothing is read until you open the section.

**Orca hands each run a bounded memory bundle of its own.** At dispatch it sends the task's goal to ccmem, which
answers the project's memories that fit it, best first (corrections included, global ones not); Orca keeps what the token
budget holds and freezes it into `work.memory` — plan and execute receive it, verify does not, and a run whose ccmem is broken or whose bundle is
over 8 KiB simply goes without (recorded on the run, never a failed run). The agents' own ccmem hooks stay out: Codex
phases run with hooks disabled in a private `CODEX_HOME`; omp phases run with `--no-extensions`; Claude phases load
`--setting-sources project,local`, which excludes the person's user-level hooks and plugins — but a target repository's
own project/local settings still load, as they should. The panel's read-only Memory section, the correction export (on by
default when `ORCA_CCMEM_BIN` is an absolute path and the control plane is on; `--no-ccmem-corrections` turns it off) and
the run-outcome writeback (`--no-ccmem-outcomes` turns it off) use the same binary.

### Metrics

The correction rate, the repair rate and review coverage across your repositories, with notes on how to read them
(the same numbers as `orca decision metrics`). Read-only.

### Continuous improvement (advanced)

`orca dev chain` runs unattended Claude Code sessions, one after another, in a clone of an **Orca** checkout, to develop
Orca itself. It is unrelated to groups and tasks. Enable its navigation in Global settings; recognized `#chains` links
remain available, and an active chain keeps its status and stop access. The section shows each repository's latest chain, starts one (goal,
maximum sessions, a soft maximum cost in USD, session timeout) and stops one after its current session. Details in
[docs/cli.md](docs/cli.md#unattended-chains-orca-dev-chain).

### Project settings

**Project settings** holds the selected project's workspace mode (worktree or clone), its integration scheme (delivery,
trigger, method, target and remote), its check commands, its flow settings (effect levels, re-run plan review, token
pool per run, allowed skill sources), its **Schedules**, and its **Plan library**. Each value names the layer it came
from (project, global or built-in) and whether a lock overrides it. A folder project shows no integration scheme and no
checks; its workspace mode, flow settings, schedules and plan library still apply, and it schedules flows only.

**Schedules** fire a flow or a group at a cron time (at most hourly). A schedule shows its next three slots, its last
fire, and whether that start was late, skipped because the previous run was still active, or waited for you. Three
failed starts in a row pause it until you resume it. A save is pinned to a plan version: a newer version is named, and
**Use the newest version** repins it. The server owns the cron, the slots and the fire outcome. A fired group either
confirms on its own (no limit, no delivery scheme) or waits for your click (a token limit or a delivery scheme); a
fired flow waits for you before any external or irreversible step. A panel with no execution port does not fire
schedules.

**Plan library** keeps the plans a project has saved (from a group or an accepted requirement split) and every version
of each, with its origin and provenance. An owner can import a plan file, import a version into a new group at once,
schedule it, download the version's bytes, or archive an entry. Importing a file trusts its tasks and their check
commands for that project. Archiving is refused while a schedule uses the entry.

## Known limitations

- With `--repo` or `--root`, projects are fixed at launch; in file mode (the default) the UI adds and renames projects,
  and removing one or changing its path needs a restart. The sidebar's selected project switches the panel's project
  views. A project's registered plans remain bound to its repository.
- A **folder project** has no UI form: add it to `projects.json` by hand while the panel is stopped. A
  **multi-directory project** takes requirements only — no imported plan, no flow, no debug open — and continuation,
  saved-result recovery and branch/PR delivery are refused on its groups.
- Flows ship with the templates under `flows/builtin/`; there is no UI to publish a new one.
- No Orca command writes the profile snapshot; you write it by hand.
- Long-lived installations accumulate run evidence. See [disk use and cleanup](#disk-use-and-what-orca-gc-does-not-reclaim)
  to find what is eligible for reclamation.

## Safety: what Orca will and will not do

**Access**

- The panel listens on loopback (`127.0.0.1`) only, and every `/api` request needs a logged-in session (a cookie).
  Requests whose `Host` is not loopback or the bound address are refused.
- The page at `/` carries no credential. A process running as you can still read the panel's signing key and its
  stores, and so act as any user.
- `--bind <addr>` opens it to other machines and is refused unless you also pass `--i-know-this-is-exposed`. There
  is **no TLS**: passwords and the session cookie cross the network in clear text. Fit for you across your own
  machines, not for a team.
- **Anyone with a session can start paid agent work**, including unattended chains that commit.

**Git and folders**

- What happens to finished work is the project's **integration scheme**. Its default is `keep`: a group's commits are
  on `orca/<groupId>` in the project's own repository, and nothing is merged or pushed. An owner can set `local` (merge
  the group's commits into a local branch), `push-target` (merge and push the result to a named remote), `push-branch`
  (push `orca/<groupId>` itself) or `github-pr` (push the branch and open a pull request with `gh`). Orca never forces a
  push and never deletes branches or worktrees; it pushes only when the scheme says so.
- Agents change code in their own worktree or clone; what reaches your repository is the `orca/<groupId>` branch
  (and, in worktree mode, the worktree entries git records). A folder project's finished work is written into its
  folder instead, file by file; a file that changed under Orca or cannot be written stops the write (`folder-changed`,
  `folder-unwritable`) and waits for your answer. Nothing in the folder is overwritten in that case.

**What it writes outside your repositories**

| Path | Written by |
|---|---|
| `$ORCA_AGENTS_TABLE` (default `$HOME/.orca/agents.json`) | `orca agent init`; its `version` fields (and `<table>.bak-auto`) also `orca agent refresh`, the Agents page and the control plane on a version drift |
| `$ORCA_PROJECTS_FILE` (default `$HOME/.orca/projects.json`) | the panel, when you add, rename, group or remove projects in the UI, or `orca project add` / `orca project remove` |
| `$ORCA_CONTROL_DIR/<repo key>` and its `.runs` / `.workspaces` / `artifacts` siblings, or `--control-state-dir` | the panel's control plane |
| `$ORCA_CORRECTIONS_DIR` (default `$HOME/.orca`) | reviews and corrections from the panel or `orca dev correct` |
| `$ORCA_VAULT_DIR` (default `$HOME/.orca/vault`) | the flow kernel and control plane: one private bare repository per folder project or flow folder |
| a folder project's or a flow's folder | the driver: a group's finished work, written file by file (never over a file that changed under it) |
| ccmem's data directory | ccmem, when it receives corrections or run outcomes through the optional CLI integration |

## Disk use, and what `orca gc` does not reclaim

The control store grows with every run, and the largest part of it is removed only when you ask for it.
`orca status --disk` reports the sizes (runs, workspaces, artifacts, staging) and, after it, a `disk-top` line naming
the five largest run directories; it reads the file system only. Without `--disk`, `orca status` adds one `warn artifacts`
line when the panel's last measurement of `artifacts/` (taken at most every 15 minutes, kept in
`<state dir>/artifacts-size.json`) is 1 GiB or more; status itself never walks the directory. What `gc` could reclaim is
the dry run's answer:

```bash
orca status --disk
orca gc --json                       # what would be removed, and why each skipped entry was skipped
orca gc --apply
orca gc --include-artifacts          # also artifacts: what would go, and what holds the rest, by reason and bytes
orca gc --include-artifacts --apply  # the running panel deletes them
```

`orca gc` reclaims two per-run trees -- `<state dir>.runs/<runId>` (ccloop's materialised result repository) and
`<state dir>.workspaces/<runId>` (Orca's own git handle) -- and nothing else. A run is eligible only when its group
carries a terminal mark (archived/closed), the run itself is terminal, the driver has finished with it, and it is older
than `--older-than-days` (unless it is among the newest `--keep-last`). `--json` lists every skip with its reason
(`too-recent`, `group-not-archived`, `cleanup-pending`, `run-not-found`, ...); nothing is force-removed, and a dirty
workspace is skipped rather than passed to `git worktree remove --force`. The driver's own rule decides whether it has
finished with a run, so there is no flag to override it. A result copy no complete archive holds is marked as the only copy.

**`artifacts` is usually the biggest directory, and `gc` touches it only with `--include-artifacts`.** Every run's
evidence and sha256-addressed blobs live in `<state dir>artifacts/` (tens of thousands of directories on a long-lived
install, and several GB). With `--include-artifacts` an artifact is planned only when something retired names it and
nothing live does: a retired run is one `gc` would reclaim (same guards, `--older-than`, `--keep-last`), in a group
archived or closed longer ago than `--older-than`; a retired group is one whose every run is retired. Everything else
that names an artifact keeps it -- any row of any table in the control store (an open group's decisions, the outbox
until it is delivered, settings), and any artifact that is itself kept, because artifacts name other artifacts. A kept
artifact that cannot be read stops the plan: nothing is planned rather than a guess. The dry run reads the store and
plans; `--apply` asks the running panel, which plans again at the moment it deletes and never deletes an artifact it
has written or reused since it started (it is refused with `panel-not-running`, and nothing is removed, when no panel
is running).

**Expect a small result.** On a typical install most of `artifacts/` is named by groups that are still open, so the dry
run says how much each reason holds -- for example `group-not-archived 41210 (4.6G, 12 groups)` with the next step
(archive them). Evidence of an archived group goes with the group once it is reclaimed: its run views then show that
evidence as missing. Artifacts nothing names at all are kept (`unreferenced`). Same-content copies are not merged.
Never delete under `artifacts/` by hand: other records still name those files.

Point these variables at a scratch directory when you are trying Orca out.

## Cost

Real agent runs spend money on your agent accounts: clarifying a requirement, splitting it, and every task run. A flow spends model usage on
its steps, bounded by the run's token pool. Budgets in `soft` mode are settled after the fact, not
prevented. Verifying saved results skips execution but may still spend model usage on validation and verification.
Chains have a soft cost limit checked after each session.

## More

- [docs/cli.md](docs/cli.md) — the CLI and development reference (the previous README).
- [AGENTS.md](AGENTS.md) — rules for agents developing Orca.
- [docs/handoff/handoff.md](docs/handoff/handoff.md) — current state and open work, for the next agent;
  [docs/handoff/reference.md](docs/handoff/reference.md) — standing conclusions by topic, read when working on one.

## Troubleshooting

The panel, task, recovery and disk symptoms have their own page: [docs/troubleshooting.md](docs/troubleshooting.md).
