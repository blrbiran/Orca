/**
 * The panel's argument parser, a leaf (#644): `orca panel install` checks a service's arguments with it
 * (src/service/config.ts), and `orca status` loads that module, so it must not pull in the panel server and its control
 * plane. server.ts re-exports everything here; its behaviour is unchanged.
 */
import { isAbsolute } from "node:path";
import { correctionsDir } from "../corrections/paths.js";
import type { CcmemAdapterOptions } from "../memory/ccmem.js";
import { controlRoot, resolveControlOptions, type ControlOptionsResolution } from "./controlOptions.js";
import { projectsFilePath, readProjectsFile, type ProjectsFileRead } from "../control/projectsFile.js";
import { NO_VIEWER_IDENTITY, PanelRejection } from "./rejection.js";

export interface PanelOptions {
  by: string;
  bind: string;
  port: number;
  confirmedExternal: boolean;
  correctionsDir: string;
  root?: string;
  /** Flow engine spec §5.1: a registered `dir` project names its kind (absent: a repository). */
  repos: Array<{ projectKey: string; path: string; kind?: "dir" }>;
  /** Absolute path to web/dist. Injected so a criterion can point at a fixture. */
  distDir?: string;
  /**
   * spec §4.3 / task 5 ruling G3: the ONE clock this subsystem injects.
   * `parsePanelArgs` never sets it -- `undefined` means the real wall clock,
   * applied where it is read (`src/panel/api.ts`'s `currentMetrics`). A
   * criterion sets this directly on the parsed options so it can fix `as_of`
   * and deep-equal a whole report against one it computed itself.
   */
  now?: () => Date;
  /** D-launch: the environment `orca dev chain start` is spawned with. Criteria put a fake claude first on its PATH. */
  chainEnv?: NodeJS.ProcessEnv;
  /** D-launch spec §2: how long POST /api/chains waits for the `started` line (default 10 s). Criteria shorten it. */
  chainStartWaitMs?: number;
  /**
   * D-launch, review fix round 1: the executable `orca dev chain start` is spawned through (default:
   * `node_modules/.bin/tsx` under the Orca checkout). `parsePanelArgs` never sets it -- a criterion points this at
   * a path that does not exist to make the spawn itself fail (ENOENT), without relying on the real filesystem
   * being in a particular broken state.
   */
  chainTsxBin?: string;
  /**
   * Assembly plan Task 1. Decided at parse time for the same reason `correctionsDir` is: the
   * answer depends on the environment, and a criterion must be able to relocate it. `enabled:
   * false` means `createPanelServer` passes no `control` dep, which is byte-for-byte the behaviour
   * that shipped before this existed.
   */
  control: ControlOptions;
  /**
   * Memory tab spec §3.4. Optional so the many criteria that build PanelOptions as a literal stay as they are
   * (plan D7); absent means not configured, and nothing starts ccmem. `parsePanelArgs` always sets it.
   */
  memory?: CcmemAdapterOptions;
  /**
   * Corrections-to-ccmem spec 2026-10-21 As-built: `--ccmem-corrections` writes closed corrections to ccmem
   * (src/memory/correctionExport.ts). On by default when ORCA_CCMEM_BIN is absolute and the control plane is on; absence
   * means either the person passed `--no-ccmem-corrections`, or ccmem/control was not configured.
   */
  ccmemCorrections?: true;
  /** Run-outcome writeback spec 2026-11-21 §3.2: on by default under the same prerequisites; `--no-ccmem-outcomes` turns it off. */
  ccmemOutcomes?: true;
  /** Project registry spec §4: present in file mode only. */
  projectsFile?: { file: string; boot: ProjectsFileRead };
  /** Accounts spec §3.3: `--session-days`, 1..30, default 15. Optional for literal options; `parsePanelArgs` always sets it. */
  sessionDays?: number;
  /** Accounts D1: the control root (`accounts.sqlite`, `jwt.key`, `initial-password`); `parsePanelArgs` sets it from the env. */
  accountsDir?: string;
}

/** What survives parsing: a rejection never reaches here, it is thrown. */
export type ControlOptions = Omit<ControlOptionsResolution, "rejection">;

/**
 * The words a panel boot accepts (tester #450). parsePanelArgs ignored anything it did not know, so
 * `orca panel --help` — after cli.ts's alias fell through to it — started a server on a random port instead of
 * printing usage, and `orca panel --bytypo x` booted a panel with nobody's identity set. Every unknown word is
 * refused by name now, the same rule the registry's own commands follow.
 */
const PANEL_VALUE_FLAGS = [
  "--by", "--bind", "--port", "--root", "--repo", "--projects-file", "--dist", "--session-days",
  "--profile", "--plan", "--control-state-dir", "--control-wake-ms", "--estimator-profile", "--estimate-mode",
] as const;
const PANEL_BOOLEAN_FLAGS = [
  "--i-know-this-is-exposed", "--no-control", "--ccmem-corrections", "--no-ccmem-corrections",
  "--ccmem-outcomes", "--no-ccmem-outcomes",
] as const;

function refuseUnknownPanelWords(args: string[]): void {
  for (let i = 0; i < args.length; i += 1) {
    const word = args[i]!;
    if (!word.startsWith("-")) continue;
    const takesValue = (PANEL_VALUE_FLAGS as readonly string[]).includes(word);
    if (!takesValue && !(PANEL_BOOLEAN_FLAGS as readonly string[]).includes(word)) {
      // Tester #450's own live shape: the refusal must name the word and point at the usage line.
      throw new PanelRejection(
        "panel-argument-invalid",
        `orca panel run does not take ${JSON.stringify(word)}; see orca panel --help for the flags it does take`,
      );
    }
    if (takesValue) i += 1;
  }
}

export function parsePanelArgs(args: string[], env: NodeJS.ProcessEnv): PanelOptions {
  refuseUnknownPanelWords(args);
  const flag = (name: string): string | undefined => {
    const index = args.indexOf(name);
    return index === -1 ? undefined : args[index + 1];
  };

  const by = flag("--by");
  if (by === undefined || by.length === 0) {
    throw new PanelRejection(
      NO_VIEWER_IDENTITY,
      "orca panel needs --by <who>. Every review and every correction it records is stamped with " +
        "it, and `by` reaches both derived ids, so a default would be a sentence nobody said " +
        "written permanently into an append-only ledger.",
    );
  }

  const repos: Array<{ projectKey: string; path: string; kind?: "dir" }> = [];
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] !== "--repo") continue;
    const pair = args[i + 1] ?? "";
    const split = pair.indexOf("=");
    if (split <= 0) {
      throw new PanelRejection(
        "malformed-repo-argument",
        `--repo wants <projectKey>=<path>, got ${JSON.stringify(pair)}`,
      );
    }
    repos.push({ projectKey: pair.slice(0, split), path: pair.slice(split + 1) });
  }

  // Project registry spec §4 / §12 C1: file mode is asked for by name. The real `orca panel` asks for it by
  // default (panelArgsWithDefaultProjects); a criterion calling this with no --repo stays in command-line mode.
  let projectsFile: PanelOptions["projectsFile"];
  const projectsFlag = args.indexOf("--projects-file");
  if (projectsFlag !== -1) {
    const file = args[projectsFlag + 1] ?? "";
    if (file.length === 0 || file.startsWith("--")) throw new PanelRejection("malformed-projects-file-argument", "--projects-file wants a path");
    if (args.includes("--repo") || args.includes("--root")) {
      throw new PanelRejection("projects-file-with-repo", "--projects-file and --repo/--root are two sources of projects; give one");
    }
    const boot = readProjectsFile(file);
    if (boot.kind === "invalid") throw new PanelRejection("projects-file-invalid", `${file}: ${boot.reason}. Fix the file; the panel never rewrites it.`);
    for (const project of boot.kind === "valid" ? boot.config.projects : []) repos.push({ projectKey: project.id, path: project.path, ...(project.kind === "dir" ? { kind: "dir" as const } : {}) });
    projectsFile = { file, boot };
  }

  const portText = flag("--port") ?? "0";
  const port = Number(portText);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new PanelRejection("malformed-port", `--port wants an integer 0-65535, got ${JSON.stringify(portText)}`);
  }

  const daysText = args.includes("--session-days") ? flag("--session-days") ?? "" : "15";
  const sessionDays = Number(daysText);
  if (!/^[0-9]+$/.test(daysText) || sessionDays < 1 || sessionDays > 30) {
    throw new PanelRejection("malformed-session-days", `--session-days wants an integer 1-30, got ${JSON.stringify(daysText)}`);
  }

  // Resolved after --repo and before the return, because it is a function of the repo list.
  // A rejection is raised here rather than carried, so no caller can hold a half-resolved plane.
  const { rejection, ...control } = resolveControlOptions(args, env, repos, projectsFile === undefined ? undefined : {
    controlStateDir: projectsFile.boot.kind === "valid" ? projectsFile.boot.config.controlStateDir ?? null : null,
  });
  if (rejection !== null) throw new PanelRejection(rejection, controlRejectionMessage(rejection));

  // Corrections-to-ccmem As-built: refused by name rather than ignored -- a flag that silently does nothing is a write the
  // person believes happens (Rule 12). #418 / Q1 ruling: the export is on by default when ORCA_CCMEM_BIN is an absolute
  // path and the control plane is on; --no-ccmem-corrections turns it off, and an explicit --ccmem-corrections keeps the
  // old refusal when either prerequisite is missing. Both flags together are refused rather than resolved silently.
  const explicitCorrections = args.includes("--ccmem-corrections");
  const optOutCorrections = args.includes("--no-ccmem-corrections");
  if (explicitCorrections && optOutCorrections) {
    throw new PanelRejection("ccmem-corrections-conflict", "use either --ccmem-corrections or --no-ccmem-corrections, not both");
  }
  const ccmemBin = env.ORCA_CCMEM_BIN ?? "";
  const ccmemCorrections = !optOutCorrections && control.enabled && (explicitCorrections || (ccmemBin !== "" && isAbsolute(ccmemBin)));
  if (explicitCorrections) {
    if (ccmemBin === "" || !isAbsolute(ccmemBin)) throw new PanelRejection("ccmem-corrections-need-ccmem", "--ccmem-corrections writes corrections through ccmem: set ORCA_CCMEM_BIN to the absolute path of ccmem");
    if (!control.enabled) throw new PanelRejection("ccmem-corrections-need-control", "--ccmem-corrections reads corrections' closed state from the control plane; it cannot run with --no-control");
  }
  // Run-outcome writeback spec 2026-11-21 §3.2: same default/opt-out shape as corrections. A flag that cannot work is
  // refused by name, and both together are a conflict rather than a silent pick.
  const explicitOutcomes = args.includes("--ccmem-outcomes");
  const optOutOutcomes = args.includes("--no-ccmem-outcomes");
  if (explicitOutcomes && optOutOutcomes) {
    throw new PanelRejection("ccmem-outcomes-conflict", "use either --ccmem-outcomes or --no-ccmem-outcomes, not both");
  }
  const ccmemOutcomes = !optOutOutcomes && control.enabled && (explicitOutcomes || (ccmemBin !== "" && isAbsolute(ccmemBin)));
  if (explicitOutcomes) {
    if (ccmemBin === "" || !isAbsolute(ccmemBin)) throw new PanelRejection("ccmem-outcomes-need-ccmem", "--ccmem-outcomes writes run outcomes through ccmem: set ORCA_CCMEM_BIN to the absolute path of ccmem");
    if (!control.enabled) throw new PanelRejection("ccmem-outcomes-need-control", "--ccmem-outcomes reads run outcomes from the control plane; it cannot run with --no-control");
  }

  return {
    by,
    bind: flag("--bind") ?? "127.0.0.1",
    port,
    confirmedExternal: args.includes("--i-know-this-is-exposed"),
    // Read at parse time, so ORCA_CORRECTIONS_DIR is honoured (Rule 17). A
    // module-level constant would have frozen the real ~/.orca in at import.
    correctionsDir: correctionsDir(env),
    root: flag("--root"),
    repos,
    distDir: flag("--dist"),
    control,
    // Memory tab spec §3.4: read at parse time from the env this panel was given, like correctionsDir. Unset or empty
    // means not configured; there is no PATH lookup, so a criterion reaches a real ccmem only by naming it.
    memory: { ccmemBin: env.ORCA_CCMEM_BIN !== undefined && env.ORCA_CCMEM_BIN !== "" ? env.ORCA_CCMEM_BIN : null, env },
    ...(ccmemCorrections ? { ccmemCorrections: true as const } : {}),
    ...(ccmemOutcomes ? { ccmemOutcomes: true as const } : {}),
    ...(projectsFile === undefined ? {} : { projectsFile }),
    sessionDays,
    // Read at parse time from the env this panel was given, like correctionsDir (Rule 17).
    accountsDir: controlRoot(env),
  };
}

/**
 * One sentence per refusal, saying what the operator must decide. These are not defaults waiting to
 * be filled in: spec §6 makes the estimator an operator choice precisely because guessing the
 * estimate mode is how a soft adapter comes to be treated as a strict one.
 */
function controlRejectionMessage(code: string): string {
  switch (code) {
    case "control-state-dir-required":
      return "more than one --repo leaves no project key to name the control state directory after; " +
        "pass --control-state-dir <path>, or --no-control if this panel is not running work.";
    case "control-wake-ms-invalid":
      return "--control-wake-ms wants a positive integer number of milliseconds.";
    case "control-estimator-profile-required":
      return "--estimator-profile <id> is required while the control plane is mounted; there is no " +
        "default estimator, because an estimate charged to the wrong profile is not a rounding error.";
    case "control-estimate-mode-required":
      return "--estimate-mode strict|soft is required while the control plane is mounted; guessing it " +
        "is how a soft adapter comes to be presented as a strict one.";
    case "control-estimate-mode-invalid":
      return "--estimate-mode wants exactly strict or soft.";
    default:
      return code;
  }
}

/** Project registry spec §12 C1: the real `orca panel` reads the projects file unless told where its projects are. */
export function panelArgsWithDefaultProjects(args: string[], env: NodeJS.ProcessEnv): string[] {
  if (args.includes("--repo") || args.includes("--root") || args.includes("--projects-file")) return args;
  return [...args, "--projects-file", projectsFilePath(env)];
}
