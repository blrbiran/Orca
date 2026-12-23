import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmod, link, lstat, mkdir, open, readdir, rename, unlink } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, parse } from "node:path";
import { answered } from "../commands/output.js";
import type { LocalIo, LocalResult } from "../commands/types.js";
import { createCcloopExecutionPort } from "../control/ccloopPort.js";
import { EntryRejection } from "../entry/envelope.js";
import { AGENTS_DIR_MODE, AGENTS_FILE_MODE, AgentsPathError, agentsTablePath, draftPathOf } from "./paths.js";

/**
 * Agent selection spec §6.7 and §8: `orca agent init|show|refresh`. With src/agents/versionRefresh.ts (agent version
 * auto-refresh spec 2026-10-20, which rewrites version fields only), the only place Orca writes the installation table,
 * which is user data outside any repository (Rule 17): the path is ORCA_AGENTS_TABLE or ~/.orca/agents.json, new
 * directories are 0700 and new files 0600 whatever the umask, an existing directory or file keeps its mode, and `init`
 * never overwrites an existing table -- the new detection goes to `<table>.draft.json` with a diff against it.
 * ccloop writes nothing outside the repository here; it only answers on stdout (spec §4.3).
 */
const MAX_OUTPUT = 16 * 1024 * 1024;
const PORT_TIMEOUT_MS = 60_000;

const refused = (message: string): EntryRejection => new EntryRejection("agents-refused", message);

function run(binary: string, args: string[], env: NodeJS.ProcessEnv): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    execFile(binary, args, { encoding: "utf8", env, maxBuffer: MAX_OUTPUT, timeout: PORT_TIMEOUT_MS }, (error, stdout, stderr) => {
      if (error && typeof (error as { code?: unknown }).code !== "number") return reject(error);
      resolve({ code: error ? Number((error as { code: number }).code) : 0, stdout: String(stdout), stderr: String(stderr) });
    });
  });
}

function settings(env: NodeJS.ProcessEnv): { table: string; binary: string } {
  let table: string;
  try { table = agentsTablePath(env); } catch (error) {
    if (error instanceof AgentsPathError) throw refused(error.message);
    throw error;
  }
  if (!isAbsolute(table)) throw refused(`ORCA_AGENTS_TABLE must be an absolute path, got ${JSON.stringify(table)}`);
  const binary = env.ORCA_CCLOOP_BIN;
  if (binary === undefined || binary.length === 0 || !isAbsolute(binary)) throw refused("ORCA_CCLOOP_BIN must name the ccloop binary by an absolute path");
  return { table, binary };
}

/** The table `ccloop agents detect` drafted, with its own schema checked; nothing else of the answer is trusted here. */
async function detectedTable(binary: string, env: NodeJS.ProcessEnv): Promise<unknown> {
  const detected = await run(binary, ["agents", "detect"], env);
  if (detected.code !== 0) throw refused(`ccloop agents detect exited ${detected.code}: ${detected.stderr.trim()}`);
  let answer: { schema?: unknown; table?: { schema?: unknown } };
  try { answer = JSON.parse(detected.stdout); } catch { throw refused("ccloop agents detect printed something that is not JSON"); }
  if (answer?.schema !== "ccloop-agents-detect-v1" || answer.table?.schema !== "ccloop-agents-table-v1") {
    throw refused("ccloop agents detect did not answer ccloop-agents-detect-v1 with a ccloop-agents-table-v1 table");
  }
  return answer.table;
}

/** Every missing ancestor of `dir` is created 0700 and chmod-ed to it, so the umask cannot widen or narrow it. */
async function ensureDirectory(dir: string): Promise<void> {
  const missing: string[] = [];
  for (let cursor = dir; cursor !== parse(cursor).root; cursor = dirname(cursor)) {
    try { await lstat(cursor); break; } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      missing.unshift(cursor);
    }
  }
  for (const path of missing) {
    await mkdir(path, { mode: AGENTS_DIR_MODE });
    await chmod(path, AGENTS_DIR_MODE);
  }
}

const tempPattern = (table: string): RegExp => new RegExp(`^\\.${basename(table).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\.orca-agents-[0-9a-f]{16}\\.tmp$`);

/**
 * spec §8: a failed init leaves at most one temporary file of its own naming pattern beside the table; the next
 * init removes those. Only regular files are removed: a symlink or directory bearing the name is not this
 * program's and is neither followed nor touched.
 */
async function removeStaleTemps(table: string): Promise<void> {
  const dir = dirname(table), pattern = tempPattern(table);
  for (const name of await readdir(dir)) {
    if (!pattern.test(name)) continue;
    const path = join(dir, name);
    if ((await lstat(path)).isFile()) await unlink(path);
  }
}

/** Written whole and 0600 into a fresh temporary file beside the table, so the final step is one atomic name change. */
async function writeTemp(table: string, bytes: string): Promise<string> {
  const temp = join(dirname(table), `.${basename(table)}.orca-agents-${randomBytes(8).toString("hex")}.tmp`);
  const handle = await open(temp, "wx", AGENTS_FILE_MODE);
  try {
    await handle.chmod(AGENTS_FILE_MODE);
    await handle.writeFile(bytes);
    await handle.sync();
  } finally { await handle.close(); }
  return temp;
}

async function exists(path: string): Promise<boolean> {
  try { await lstat(path); return true; } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

/**
 * Handoff §4.0 item 5 (first-use dead end, seat G1 2026-11-12): the Web's owner-only detection (ccloop's protected
 * preview/apply) needs a table to preview against, and a first-use machine has none. This writes the empty table
 * `{schema, installations: {}}` the way `init` writes a table -- 0700 directories, a 0600 temporary file, `link` so a
 * table that exists (or appears meanwhile) is never replaced -- and answers whether it wrote one. The installations
 * themselves then come only through the owner's preview and apply.
 */
export async function seedEmptyAgentsTable(table: string): Promise<boolean> {
  if (await exists(table)) return false;
  await ensureDirectory(dirname(table));
  await removeStaleTemps(table);
  const temp = await writeTemp(table, `${JSON.stringify({ schema: "ccloop-agents-table-v1", installations: {} }, null, 2)}\n`);
  try { await link(temp, table); return true; }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    return false;
  } finally { await unlink(temp); }
}

const printed = (line: string): string => `orca agents: ${line}`;

async function init(env: NodeJS.ProcessEnv): Promise<LocalResult> {
  const { table, binary } = settings(env);
  const bytes = `${JSON.stringify(await detectedTable(binary, env), null, 2)}\n`;
  await ensureDirectory(dirname(table));
  await removeStaleTemps(table);
  const temp = await writeTemp(table, bytes);
  if (!(await exists(table))) {
    try {
      // link, not rename: link refuses an existing name, so a table that appeared since the check is never replaced.
      await link(temp, table);
      await unlink(temp);
      return answered({ schema: "orca-agent-init-v1", table, draft: null, diff: null }, () => printed(`wrote ${table}`));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
  }
  const draft = draftPathOf(table);
  // The draft is this program's own output; replacing it is allowed, and rename replaces a symlink, never its target.
  await rename(temp, draft);
  const kept = `${table} exists and was left unchanged; the new detection is in ${draft}`;
  const { code, stdout: diff, stderr } = await run("git", ["diff", "--no-index", "--no-color", "--", table, draft], env);
  // The draft is written by now, so the refusal says where.
  if (code !== 0 && code !== 1) throw refused(`${kept}; git diff failed: ${stderr.trim()}`);
  return answered({ schema: "orca-agent-init-v1", table, draft, diff }, () => `${printed(kept)}\n${code === 0 ? printed("the draft and the table are identical") : diff}`);
}

/** ccloop's own diagnostics about the table pass through to stderr. */
async function show(env: NodeJS.ProcessEnv, io: Pick<LocalIo, "stderr">): Promise<LocalResult> {
  const { table, binary } = settings(env);
  const { code, stdout, stderr } = await run(binary, ["agents", "validate", table], env);
  if (stderr.length > 0) io.stderr(stderr);
  const validation = { exitCode: code, output: stdout };
  const head = `ccloop agents validate ${table} (exit ${code}):\n${stdout}`;
  const port = createCcloopExecutionPort({ binary, agentsTablePath: table, timeoutMs: PORT_TIMEOUT_MS });
  const reason = (error: unknown): string => (error instanceof Error ? error.message : String(error));
  let listed;
  try { listed = (await port.listAgents()).installations; } catch (error) {
    return answered({ schema: "orca-agent-show-v1", table, validation, refused: reason(error), installations: [] }, ({ refused }) => `${head}ccloop control capabilities refused the table: ${refused}`, 1);
  }
  const installations: Array<{ id: string; kind: string; version: string; selection?: unknown; configHash?: string; refused?: string }> = [];
  for (const { id, kind, version } of listed) {
    try {
      const { selection, configHash } = await port.resolveAgent({ agent: id });
      installations.push({ id, kind, version, selection, configHash });
    } catch (error) { installations.push({ id, kind, version, refused: reason(error) }); }
  }
  return answered({ schema: "orca-agent-show-v1", table, validation, refused: null, installations }, () => `${head}${installations.map((row) =>
    `${row.id} (${row.kind} ${row.version}): ${row.refused === undefined ? `${JSON.stringify(row.selection)} configHash ${row.configHash}` : `refused: ${row.refused}`}\n`).join("")}`,
  code !== 0 || installations.some((row) => row.refused !== undefined) ? 1 : 0);
}

/**
 * Agent version auto-refresh spec 2026-10-20 §3.4: record the versions ccloop observes the installed CLIs answer (only
 * each installation's `version` changes; versionRefresh.ts). Exit 1 when a probe answered nothing or ccloop refused.
 */
async function refresh(env: NodeJS.ProcessEnv): Promise<LocalResult> {
  const { table, binary } = settings(env);
  const port = createCcloopExecutionPort({ binary, agentsTablePath: table, timeoutMs: PORT_TIMEOUT_MS });
  let rows;
  try { rows = (await port.refreshAgentVersions!()).rows; } catch (error) {
    throw refused(`could not refresh ${table}: ${error instanceof Error ? error.message : String(error)}`);
  }
  return answered({ schema: "orca-agent-refresh-v1", table, rows }, () => rows.map((row) =>
    `${row.id}: ${row.outcome === "updated" ? `${row.recorded} -> ${row.observed}` : row.outcome === "unchanged" ? `unchanged (${row.recorded})` : `probe failed (table ${row.recorded})`}`).join("\n"),
  rows.some((row) => row.outcome === "unavailable") ? 1 : 0);
}

export const runAgentsCommand = (sub: "init" | "show" | "refresh", env: NodeJS.ProcessEnv, io: Pick<LocalIo, "stderr">): Promise<LocalResult> =>
  (sub === "init" ? init(env) : sub === "show" ? show(env, io) : refresh(env));
