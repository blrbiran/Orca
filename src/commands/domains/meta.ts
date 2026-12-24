import type { CommandDef } from "../types.js";
import { DOCTOR_STORAGE_FLAG } from "../stateDirFlags.js";

/** CLI v2 spec §4, §8: the commands that are not a domain's action. */
export const META_ROWS: CommandDef[] = [
  {
    domain: "status", action: null, summary: "one screen: is the panel answering, what work waits on a person, and the facts around it (read-only, starts nothing)",
    positionals: [], flags: [
      { name: "disk", type: "boolean", summary: "also report disk use: the run/workspace roots, artifacts and staging, the control database, its backups, pages (free pages, auto_vacuum mode) and suite baselines, and the five largest run directories" },
    ], access: "panel-local",
    mapsTo: { kind: "local", load: async () => (await import("../status.js")).runStatus },
    exitCodes: { 0: "every check ok (warnings allowed)", 1: "a check failed" },
    examples: ["orca status", "orca status --json", "orca status --disk"], format: () => "",
  },
  // Issue #366: the retention/GC half. Dry run by default; only the two per-run roots are touched, and artifacts only with
  // --include-artifacts (tester #468), deleted by the panel.
  {
    domain: "gc", action: null,
    summary: "reclaim disk from settled runs in archived groups: <stateDir>.runs/<runId> and <stateDir>.workspaces/<runId>, and with --include-artifacts the stored artifacts only they name; dry run by default",
    positionals: [], flags: [
      { name: "apply", type: "boolean", summary: "actually delete (default: print what would be removed and how much it would free). With --orphans, reuse the dry run's --if-plan token" },
      { name: "if-plan", type: "string", summary: "with --orphans --apply only: require the exact plan shown by a previous preview with the same options and control store" },
      { name: "older-than", type: "integer", summary: "keep runs, and groups whose last run ended, within this many days (default 30; 0 = no age floor)" },
      { name: "keep-last", type: "integer", summary: "keep the newest N runs regardless of age" },
      { name: "include-uncleaned", type: "boolean", summary: "also reclaim runs whose driver never finished its cleanup (marked in the plan; every other guard still holds). Run trees only: it does not touch artifacts" },
      // Tester #468: off by default. The dry run reads the store here (read-only); --apply asks the running panel to delete.
      { name: "include-artifacts", type: "boolean", summary: "also plan the stored artifacts (<stateDir>/artifacts) that only retired runs and archived groups name, and say what holds the rest, by reason and bytes. With --apply the panel deletes them (it must be running)" },
      // Tester #560 (spec 2026-12-02-control-db-row-reclaim-design.md §2.6): plan only; the panel's daily pass is the writer.
      { name: "include-records", type: "boolean", summary: "also show what the panel's daily record prune would drop: the prompt text of single calls that ended over 30 days ago (their digest and size are kept), what keeps the rest by reason, every control-database record kind by rows and bytes, the last pass, and every control-database table with its rows, bytes and retention class (kept, capped, pruned-field, owner-deletes, state, orphan-reclaim) plus the page facts (free pages, auto_vacuum mode). Read-only even with --apply; `orca orchestration set --record-prune off` stops the pass" },
      { name: "group", type: "string", summary: "limit to one group's runs (with --orphans: that group and the groups it must be deleted with)" },
      // #670 (spec docs/superpowers/specs/2026-12-18-orphan-gc-design.md §4): dry run here; --apply asks the panel.
      { name: "orphans", type: "boolean", summary: "plan deleting archived groups whose project is no longer registered (and every row, run tree, workspace and exclusive artifact they own), idle for --older-than days (default 30). Spend and command-audit rows are kept. Any live state or outside reference keeps a group, named by reason. With --apply the panel exports the rows to <stateDir>/orphan-reclaim/ and deletes only the groups this dry run listed (it must be running, in file mode)" },
    ], access: "panel-local",
    mapsTo: { kind: "local", load: async () => (await import("../local/gc.js")).runGc },
    exitCodes: { 0: "the plan ran (dry run, or applied)", 1: "refused here: no control store, or it cannot be read; with --include-artifacts --apply, no panel running (nothing removed)", 2: "--include-artifacts --apply or --orphans --apply: the panel refused (nothing removed)" },
    examples: ["orca gc", "orca gc --older-than 7 --keep-last 3", "orca gc --apply --group my-group", "orca gc --apply --include-uncleaned --older-than 30", "orca gc --include-artifacts", "orca gc --include-records", "orca gc --include-artifacts --apply", "orca gc --orphans", "orca gc --orphans --apply --if-plan <preview-token>", "orca gc --json"], format: () => "",
  },
  {
    domain: "doctor", action: null, summary: "status's checks plus slower ones (agent CLIs on the service PATH, ~/.orca modes, stale sockets), with one fix line per failure (read-only)",
    positionals: [], flags: [DOCTOR_STORAGE_FLAG], access: "panel-local",
    mapsTo: { kind: "local", load: async () => (await import("../doctor.js")).runDoctor },
    exitCodes: { 0: "every check ok (warnings allowed)", 1: "a check failed" },
    examples: ["orca doctor", "orca doctor --storage", "orca doctor --storage --control-state-dir /path/to/state"], format: () => "",
  },
  {
    domain: "version", action: null, summary: "the CLI's version (the orca-control skill's version: should equal it)",
    positionals: [], flags: [], access: "panel-local",
    mapsTo: { kind: "local", load: async () => (await import("../status.js")).runVersion },
    examples: ["orca version", "orca version --json"], format: () => "",
  },
  // CLI browser login spec (2026-11-11) §6: the person token, approved by an owner in the browser (sent only with --as-person).
  {
    domain: "auth", action: "login", summary: "store a person token for this terminal: an owner approves its code in the browser where they are signed in; used only with --as-person",
    positionals: [], flags: [
      { name: "no-browser", type: "boolean", summary: "print the code and URL only; do not open a browser (also the case over SSH on macOS and on Linux without a display)" },
    ], access: "open",
    mapsTo: { kind: "local", load: async () => (await import("../person.js")).runAuthLogin },
    exitCodes: { 2: "the panel refused, the request was denied or expired, or its URL was not a loopback URL", 130: "interrupted; the request was cancelled" },
    examples: ["orca auth login", "orca auth login --no-browser"], format: () => "",
  },
  {
    domain: "auth", action: "logout", summary: "revoke the stored person token and remove it (the same as orca logout)",
    positionals: [], flags: [], access: "open",
    mapsTo: { kind: "local", load: async () => (await import("../person.js")).runLogout },
    examples: ["orca auth logout"], format: () => "",
  },
  {
    domain: "auth", action: "status", summary: "the stored person token's account and expiry (never the token)",
    positionals: [], flags: [], access: "panel-local",
    mapsTo: { kind: "local", load: async () => (await import("../person.js")).runAuthStatus },
    examples: ["orca auth status"], format: () => "",
  },
  // CLI v2 spec §15.3: a person token for an attended terminal session (sent only with --as-person).
  {
    domain: "login", action: null, summary: "store a person token by typing the panel account's password here (members and isolated test panels; otherwise prefer orca auth login); used only with --as-person",
    positionals: [], flags: [
      { name: "name", type: "string", required: true, summary: "the panel account to log in as" },
      { name: "password-stdin", type: "boolean", summary: "an isolated test panel only: read the password as one line from stdin (refused for any path under the real ~/.orca)" },
    ], access: "open",
    mapsTo: { kind: "local", load: async () => (await import("../person.js")).runLogin },
    exitCodes: { 2: "the panel refused the name or the password", 130: "cancelled at the password; nothing was sent" },
    examples: ["orca login --name ana", "printf '%s\\n' \"$PW\" | orca login --name tester --password-stdin --control-state-dir /tmp/test-panel/state"], format: () => "",
  },
  {
    domain: "logout", action: null, summary: "revoke the stored person token and remove it",
    positionals: [], flags: [], access: "open",
    mapsTo: { kind: "local", load: async () => (await import("../person.js")).runLogout },
    examples: ["orca logout"], format: () => "",
  },
  // P0.4 of the 2026-12-06 refactor plan: a consistent, verified snapshot of the control store, and a restore that
  // refuses to lose newer accepted work. Both read --control-state-dir/ORCA_CONTROL_DIR (Rule 17).
  {
    domain: "store", action: "backup", summary: "write a consistent, integrity-checked snapshot of the control store (works with the panel running). Orca rotates unnamed snapshots in the state directory, keeping the newest 3 and the last 2 release switches",
    positionals: [], flags: [
      { name: "output", type: "string", summary: "directory for the snapshot and its manifest (default: the control state dir). Copies in a different directory are kept until you remove them" },
      { name: "name", type: "string", summary: "keep this snapshot until you remove it. Choose a base name such as before-upgrade. Orca reserves the generated control-<timestamp> names" },
    ], access: "panel-local",
    mapsTo: { kind: "local", load: async () => (await import("../local/store.js")).runStoreBackup },
    exitCodes: { 0: "the snapshot was written and passed an integrity check", 1: "refused (no store, an existing name, a failed integrity check)" },
    examples: ["orca store backup", "orca store backup --output ~/backups --name before-upgrade --json"], format: () => "",
  },
  {
    domain: "store", action: "restore", summary: "replace the control store with a snapshot; refuses to lose newer accepted work unless --force, and refuses while a panel holds it",
    positionals: [], flags: [
      { name: "from", type: "string", required: true, summary: "the .snapshot file to restore" },
      { name: "force", type: "boolean", summary: "restore a snapshot older than the live store (loses the commits the live store holds)" },
      { name: "dry-run", type: "boolean", summary: "print what would happen: both stores' change markers and whether the restore would lose work" },
      { name: "panel-stopped", type: "boolean", summary: "affirm that no panel holds the store (required when a socket exists)" },
    ], access: "panel-local",
    mapsTo: { kind: "local", load: async () => (await import("../local/store.js")).runStoreRestore },
    exitCodes: { 0: "the store was replaced (the previous one was moved aside)", 1: "refused: a panel holds the store, the snapshot is older than the live store without --force, or the snapshot fails integrity" },
    examples: ["orca store restore --from /backups/control-2026.snapshot --dry-run", "orca store restore --from /backups/control-2026.snapshot --panel-stopped --force"], format: () => "",
  },
  {
    domain: "store", action: "list", summary: "every copy of the control store under the control state dir, newest first: automatic ones with why Orca took them (release switch, migration, profile carry-over, manual; legacy copies from before 2026-12-20 have no manifest) and named ones",
    positionals: [], flags: [], access: "panel-local",
    mapsTo: { kind: "local", load: async () => (await import("../local/store.js")).runStoreList },
    examples: ["orca store list", "orca store list --json"], format: () => "",
  },
  // Release-snapshot spec 2026-12-19 R5 (#725): the person's way to remove snapshots, named ones included.
  {
    domain: "store", action: "remove", summary: "remove snapshots (and their manifests), or legacy copies by file name, from the control state dir; lists them unless --apply",
    positionals: [{ name: "names", summary: "names as orca store list prints them (.snapshot optional for a snapshot)", required: true, variadic: true }],
    flags: [{ name: "apply", type: "boolean", summary: "actually remove them (default: print what would be removed and how much it frees)" }], access: "panel-local",
    mapsTo: { kind: "local", load: async () => (await import("../local/store.js")).runStoreRemove },
    exitCodes: { 0: "listed (dry run) or removed", 1: "refused (no such snapshot, a name with a path separator) or a removal failed (named)" },
    examples: ["orca store remove pre-20261214-694", "orca store remove pre-20261214-694 pre-20261215-646 --apply"], format: () => "",
  },
  // A read proves a stored record's bytes hash to its id; the canonical *form* proof lives at the writer and here, once.
  // It reports, it never repairs: a record that is not canonical was written by a path that bypassed writeCanonicalRecord.
  {
    domain: "store", action: "scrub", summary: "verify every stored canonical record: its bytes hash to its id (always) and are the canonical encoding of their JSON (reported, never repaired). `orca store restore` runs it by itself, and so does the release gate",
    positionals: [], flags: [], access: "panel-local",
    mapsTo: { kind: "local", load: async () => (await import("../local/store.js")).runStoreScrub },
    exitCodes: { 0: "every record verified (or the store has none)", 1: "at least one record is damaged or non-canonical; each is named" },
    examples: ["orca store scrub", "orca store scrub --json"], format: () => "",
  },
  // P0.2 of the 2026-12-06 refactor plan: an immutable build artifact with a rollback. A release is the exact build a
  // rollback restores; `use` points the deploy slot at a verified artifact and restarts a running panel on it (one-build spec D2').
  {
    domain: "release", action: "build", summary: "copy the built backend, panel bundle and package into an immutable release artifact with a file-hash manifest",
    positionals: [], flags: [], access: "panel-local",
    mapsTo: { kind: "local", load: async () => (await import("../local/release.js")).runReleaseBuild },
    exitCodes: { 0: "the artifact was written", 1: "refused (not built, a build output missing, the name is taken)" },
    examples: ["npm run build && orca release build", "orca release build --json"], format: () => "",
  },
  {
    domain: "release", action: "list", summary: "the release artifacts under the panel dir, newest first, the current one starred",
    positionals: [], flags: [], access: "panel-local",
    mapsTo: { kind: "local", load: async () => (await import("../local/release.js")).runReleaseList },
    examples: ["orca release list"], format: () => "",
  },
  {
    domain: "release", action: "current", summary: "the artifact the deploy slot points at",
    positionals: [], flags: [], access: "panel-local",
    mapsTo: { kind: "local", load: async () => (await import("../local/release.js")).runReleaseCurrent },
    examples: ["orca release current", "orca release current --json"], format: () => "",
  },
  {
    domain: "release", action: "verify", summary: "re-hash an artifact against its manifest; a changed or missing file is a refusal",
    positionals: [], flags: [{ name: "artifact", type: "string", summary: "a release name as release list prints it, a directory path, or newest|current|previous (default: current)" }], access: "panel-local",
    mapsTo: { kind: "local", load: async () => (await import("../local/release.js")).runReleaseVerify },
    exitCodes: { 0: "every file matches", 1: "a file is missing or changed, or no artifact was named" },
    examples: ["orca release verify", "orca release verify --artifact <name>"], format: () => "",
  },
  {
    domain: "release", action: "use", summary: "snapshot the control store, point the deploy slot at a verified artifact (keeps the displaced one as previous), and restart a running panel on it with that release's own panel restart",
    positionals: [], flags: [
      { name: "artifact", type: "string", required: true, summary: "a release name as release list prints it, a directory path, or newest|current|previous (newest: the one packaged last)" },
      { name: "skip-store-snapshot", type: "boolean", summary: "switch without the store snapshot the switch otherwise takes first (a full disk, a store too damaged to copy)" },
      { name: "no-restart", type: "boolean", summary: "switch only; the running panel keeps its release until orca panel restart" },
    ], access: "panel-local",
    mapsTo: { kind: "local", load: async () => (await import("../local/release.js")).runReleaseUse },
    exitCodes: { 0: "the slot now points at the artifact and a running panel runs it (the live store was snapshotted first; a one-step rollback also prints how to restore that snapshot); with no running panel nothing was started", 1: "refused (no such release, the artifact fails its manifest, or the store snapshot failed -- nothing switched), or switched but the panel restart failed (run orca panel restart)" },
    examples: ["npm run build && orca release build && orca release use --artifact newest", "orca release use --artifact previous"], format: () => "",
  },
  {
    domain: "help", action: null, summary: "this list, or one domain's or one command's help (with --json: the same as data)",
    positionals: [{ name: "topic", summary: "a domain, or a domain and an action", required: false, variadic: true }],
    flags: [], access: "panel-local",
    mapsTo: { kind: "local", load: async () => (await import("../help.js")).runHelp },
    examples: ["orca help", "orca help group", "orca help group start", "orca help group show --json"], format: () => "",
  },
];
