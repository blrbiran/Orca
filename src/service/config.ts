import { accessSync, closeSync, constants, openSync, readFileSync, readSync, readdirSync, statSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import { PanelRejection } from "../panel/rejection.js";
import { panelArgsWithDefaultProjects, parsePanelArgs } from "../panel/panelArgs.js";
import { ServiceRejection } from "./rejection.js";

/** Spec §3 plus plan D3: the only variables taken from the installing shell. Every one of them is a path. */
export const CAPTURED_ENV = [
  "ORCA_AGENTS_TABLE", "ORCA_CCMEM_BIN", "ORCA_SYNCSKILL_BIN", "ORCA_CCLOOP_BIN", "ORCA_CONTROL_DIR",
  "SYNCSKILL_DIR", "CCMEM_DATA_ROOT", "ORCA_CORRECTIONS_DIR", "ORCA_PROJECTS_FILE",
] as const;
export const SYSTEM_PATH_DIRS = ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"];
export const SERVICE_CONFIG_SCHEMA = "orca-panel-service-v1";

export interface ServiceConfigV1 { schema: typeof SERVICE_CONFIG_SCHEMA; node: string; entry: string; args: string[]; env: Record<string, string> }
export interface ServiceConfigInput {
  args: string[]; env: NodeJS.ProcessEnv; execPath: string; checkout: string; home: string; panelDir: string;
  /** P0.2: run the current release artifact's `dist/cli.js` instead of the checkout's build. Default: the checkout. */
  entryOverride?: string;
  /** P2 (spec 2026-12-24 checks decide): the login shell's PATH directories, in order; null when it could not be read. */
  loginDirs?: readonly string[] | null;
  isDirectory?: (path: string) => boolean;
  /** The agents table's text, or null when it cannot be read. A seam so a criterion never reads the real ~/.orca. */
  readTable?: (path: string) => string | null;
}

/** Plan D6: flags whose value is (or ends in) a path. */
const PATH_FLAGS = new Set(["--repo", "--root", "--profile", "--projects-file", "--control-state-dir", "--dist", "--plan"]);
const pathOf = (flag: string, value: string): string =>
  flag === "--repo" ? value.slice(value.indexOf("=") + 1) : flag === "--plan" ? value.split("=").slice(2).join("=") : value;
const VERSION_MANAGER = /\/(\.nvm|\.fnm|fnm|\.volta|\.asdf)\//;

const defaultIsDirectory = (path: string): boolean => { try { return statSync(path).isDirectory(); } catch { return false; } };
const defaultReadTable = (path: string): string | null => { try { return readFileSync(path, "utf8"); } catch { return null; } };
const isExecutableFile = (path: string): boolean => {
  try { accessSync(path, constants.X_OK); return statSync(path).isFile(); } catch { return false; }
};
/** The first line of a file, read from its first 256 bytes only: an agent command can be a large native binary. */
function firstLine(path: string): string {
  let fd: number | undefined;
  try {
    fd = openSync(path, "r");
    const buffer = Buffer.alloc(256);
    return buffer.subarray(0, readSync(fd, buffer, 0, buffer.length, 0)).toString("latin1").split("\n")[0]!;
  } catch { return ""; } finally { if (fd !== undefined) closeSync(fd); }
}

/**
 * Issue #72: the directories the agents the service will run need on PATH. Each absolute agent command's own directory,
 * and, for a `#!/usr/bin/env <name>` script, the first directory of `searchPath` that holds <name> (omp is
 * `#!/usr/bin/env bun` under ~/.bun/bin).
 */
function agentPathDirs(tablePath: string, searchPath: string, readTable: (path: string) => string | null): { dirs: string[]; warnings: string[] } {
  const text = readTable(tablePath);
  let installations: unknown;
  try { installations = text === null ? undefined : (JSON.parse(text) as { installations?: unknown }).installations; } catch { installations = undefined; }
  if (installations === null || typeof installations !== "object") {
    return { dirs: [], warnings: [`agents table ${tablePath} could not be read as an agents table; the service PATH carries no agent directories. Re-run orca panel install once it can.`] };
  }
  const searched = searchPath.split(":").filter((dir) => isAbsolute(dir));
  const dirs: string[] = [], warnings: string[] = [];
  for (const [id, installation] of Object.entries(installations as Record<string, unknown>)) {
    const command = (installation as { command?: unknown } | null)?.command;
    const executable = Array.isArray(command) ? command[0] : undefined;
    if (typeof executable !== "string" || !isAbsolute(executable)) continue;
    dirs.push(dirname(executable));
    const name = /^#!\s*\/usr\/bin\/env\s+([^\s/-][^\s/]*)/.exec(firstLine(executable))?.[1];
    if (name === undefined) continue;
    const found = searched.find((dir) => isExecutableFile(join(dir, name)));
    if (found !== undefined) dirs.push(found);
    else warnings.push(`agent ${id}: ${executable} starts with #!/usr/bin/env ${name}, but ${name} is not on the PATH searched for it; the service PATH leaves it out and ${id} will fail to start under the service`);
  }
  return { dirs, warnings };
}

/**
 * P2 (spec 2026-12-24 checks decide): the service's PATH. The login shell's directories in their order, then whichever of
 * node's own, the agents' and the system's it lacks; an agent's interpreter is looked up there too, so nothing depends on
 * the terminal that ran the command. With no login PATH (P3): the list from before, with the interpreter looked up on that
 * terminal's PATH. Existing directories only.
 */
export function servicePathOf(input: {
  loginDirs: readonly string[] | null; node: string; agentsTable: string | undefined; shellPath: string;
  isDirectory?: (path: string) => boolean; readTable?: (path: string) => string | null;
}): { path: string; warnings: string[] } {
  const isDirectory = input.isDirectory ?? defaultIsDirectory;
  const login = (input.loginDirs ?? []).filter(isDirectory);
  const searchPath = login.length > 0 ? [...login, dirname(input.node), ...SYSTEM_PATH_DIRS].join(":") : input.shellPath;
  const agents = input.agentsTable === undefined ? { dirs: [], warnings: [] } : agentPathDirs(input.agentsTable, searchPath, input.readTable ?? defaultReadTable);
  const dirs = [...login, dirname(input.node), ...agents.dirs, ...SYSTEM_PATH_DIRS].filter((dir, index, all) => all.indexOf(dir) === index && isDirectory(dir));
  return { path: dirs.join(":"), warnings: agents.warnings };
}

export function buildServiceConfig(input: ServiceConfigInput): { config: ServiceConfigV1; warnings: string[] } {
  const { args } = input;
  if (args.includes("--service")) throw new ServiceRejection("service-argument-reserved", "--service is added by the service itself; leave it out");
  for (let i = 0; i < args.length; i += 1) {
    const value = args[i + 1];
    if (PATH_FLAGS.has(args[i]!) && value !== undefined && !isAbsolute(pathOf(args[i]!, value))) {
      throw new ServiceRejection("service-path-not-absolute", `${args[i]} ${value}: the service does not run in this shell's directory; give an absolute path`);
    }
  }
  if (!isAbsolute(input.panelDir)) throw new ServiceRejection("service-path-not-absolute", `ORCA_PANEL_DIR=${input.panelDir}: give an absolute path`);
  // Plan D7: the panel's own parser, so install refuses exactly what the service would refuse at every start.
  try { parsePanelArgs(panelArgsWithDefaultProjects(args, input.env), input.env); }
  catch (error) {
    if (error instanceof PanelRejection) throw new ServiceRejection("service-panel-args-invalid", `${error.code}: ${error.message}`);
    throw error;
  }
  const env: Record<string, string> = {};
  for (const name of CAPTURED_ENV) {
    const value = input.env[name];
    if (value === undefined || value === "") continue;
    if (!isAbsolute(value)) throw new ServiceRejection("service-path-not-absolute", `${name}=${value}: the service does not run in this shell's directory; give an absolute path`);
    env[name] = value;
  }
  const servicePath = servicePathOf({
    loginDirs: input.loginDirs ?? null, node: input.execPath, agentsTable: env.ORCA_AGENTS_TABLE, shellPath: input.env.PATH ?? "",
    ...(input.isDirectory === undefined ? {} : { isDirectory: input.isDirectory }), ...(input.readTable === undefined ? {} : { readTable: input.readTable }),
  });
  env.HOME = input.home;
  env.PATH = servicePath.path;
  env.NODE_OPTIONS = "";
  env.ORCA_PANEL_DIR = input.panelDir;
  const sorted = Object.fromEntries(Object.keys(env).sort().map((key) => [key, env[key]!]));
  const entry = input.entryOverride ?? checkDist(input.checkout);
  const warnings = VERSION_MANAGER.test(input.execPath)
    ? [`node ${input.execPath} is managed by a version manager; uninstalling that version stops the service. Re-run orca panel install after changing node.`]
    : [];
  warnings.push(...servicePath.warnings);
  return { config: { schema: SERVICE_CONFIG_SCHEMA, node: input.execPath, entry, args: [...args], env: sorted }, warnings };
}

/**
 * Issue #72 follow-up: a restart that cannot read the login shell keeps service.json's PATH, so one written before install
 * put agent directories on it keeps failing them. An interpreter the stored PATH reaches needs nothing. The directories the agents table service.json names needs
 * (existing ones only) that the stored PATH lacks. No table named: none needed.
 */
export function missingAgentPathDirs(config: ServiceConfigV1, shellPath: string): string[] {
  const table = config.env.ORCA_AGENTS_TABLE;
  if (table === undefined) return [];
  const stored = (config.env.PATH ?? "").split(":");
  return agentPathDirs(table, `${config.env.PATH ?? ""}:${shellPath}`, defaultReadTable).dirs.filter((dir) => !stored.includes(dir) && defaultIsDirectory(dir));
}

/** Spec §3: the service runs the built dist/cli.js; a missing or stale build is refused by name. */
export function checkDist(checkout: string): string {
  const entry = join(checkout, "dist", "cli.js");
  // P0.2 (#644): a release artifact has no sources beside its dist. Its freshness is its manifest, not a source scan.
  if (isReleaseArtifact(checkout)) {
    if (!existsSyncFile(entry)) throw new ServiceRejection("service-dist-missing", `${entry} does not exist in release artifact ${checkout}`);
    if (!existsSyncFile(join(checkout, "dist", "build-info.json"))) throw new ServiceRejection("service-dist-missing", `${checkout} has no dist/build-info.json`);
    return entry;
  }
  let built: number;
  try { built = statSync(entry).mtimeMs; }
  catch { throw new ServiceRejection("service-dist-missing", `${entry} does not exist; run npm run build in ${checkout}`); }
  for (const item of readdirSync(join(checkout, "src"), { withFileTypes: true, recursive: true })) {
    if (!item.isFile() || !item.name.endsWith(".ts")) continue;
    const file = join(item.parentPath, item.name);
    if (statSync(file).mtimeMs > built) throw new ServiceRejection("service-dist-stale", `${file} is newer than ${entry}; run npm run build in ${checkout}`);
  }
  return entry;
}

const existsSyncFile = (path: string): boolean => { try { return statSync(path).isFile(); } catch { return false; } };

/**
 * P0.2 (#644): a release artifact root is identified by its own manifest schema, not by directory names. Anything else
 * (a checkout, a directory without a manifest) keeps the source-tree checks byte for byte.
 */
export function isReleaseArtifact(root: string): boolean {
  try {
    const parsed = JSON.parse(readFileSync(join(root, "manifest.json"), "utf8")) as { schema?: unknown } | null;
    return parsed !== null && typeof parsed === "object" && parsed.schema === "orca-release-artifact-v1";
  } catch { return false; }
}

/** The artifact's manifest, or null when the root is not an artifact or its manifest cannot be read as one. */
export function readReleaseManifest(root: string): { schema: string; commit: string | null; files: Record<string, string> } | null {
  try {
    const parsed = JSON.parse(readFileSync(join(root, "manifest.json"), "utf8")) as { schema?: unknown; commit?: unknown; files?: unknown } | null;
    if (parsed === null || typeof parsed !== "object" || parsed.schema !== "orca-release-artifact-v1") return null;
    const files = parsed.files !== null && typeof parsed.files === "object" ? parsed.files as Record<string, string> : {};
    return { schema: "orca-release-artifact-v1", commit: typeof parsed.commit === "string" ? parsed.commit : null, files };
  } catch { return null; }
}
