import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { isAbsolute } from "node:path";
import { MemoryError, type MemoryRecord } from "./adapter.js";
import { parseCcmemRunExport, type CcmemRunExport } from "./ccmemExport.js";

/**
 * Memory in runs spec (`2026-11-20-memory-in-runs-and-read-api-design.md` §4.1), as changed by
 * `2026-12-25-run-memory-by-task-design.md`: Orca produces one bounded bundle at A2 and freezes it into the run's
 * envelope. ccloop verifies the sha256 and puts the text into plan and execute only.
 *
 * - ccmem chooses: Orca sends it the task's goal and keeps the order of its answer. Which memory fits is decided in one place;
 * - Orca only bounds: a row that would pass the token budget is left out, and an over-size bundle is **dropped** with an
 *   error on the run, never truncated and never a refused envelope;
 * - the goal is private: it goes on stdin, and no error here repeats what the child printed;
 * - a ccmem failure is recorded, never thrown: memory is an amplifier, not a prerequisite.
 */
export const MEMORY_BUNDLE_MAX_BYTES = 8192;
export const MEMORY_DEFAULT_BUDGET_TOKENS = 1200;
const CCMEM_TIMEOUT_MS = 30_000;
const CCMEM_MAX_BUFFER = 1024 * 1024;
const HEADER = "## ccmem context\n";

export interface MemoryBundle {
  format: "ccloop-memory-v1";
  sha256: string;
  tokens: number;
  ids: number[];
  text: string;
}

/** ccmem's answer: a bundle, a named failure, or (#748) a named reason the selection is empty. */
export interface MemoryBundleOutcome { bundle: MemoryBundle | null; error?: string; none?: "no-project-memory" | "none-selected" }

/** The producer's own estimate (ccloop never re-tokenizes): ASCII ≈ 4 chars/token, every other code point 1 token. */
export function estimateMemoryTokens(text: string): number {
  let ascii = 0;
  let other = 0;
  for (const char of text) {
    if ((char.codePointAt(0) ?? 0) < 128) ascii += 1;
    else other += 1;
  }
  return Math.ceil(ascii / 4) + other;
}

function renderRow(record: MemoryRecord): string {
  return `- (${record.kind}) ${record.content}`;
}

/** The bundle for one ccmem answer, or the named reason there is none. */
export function memoryBundleOf({ total, rows }: CcmemRunExport, budgetTokens = MEMORY_DEFAULT_BUDGET_TOKENS): MemoryBundleOutcome {
  const render = (records: readonly MemoryRecord[]): string => `${HEADER}${records.map(renderRow).join("\n")}\n`;
  const selected: MemoryRecord[] = [];
  for (const record of rows) {
    if (estimateMemoryTokens(render([...selected, record])) <= budgetTokens) selected.push(record);
  }
  // #748 rev2 R2.2: a project with no memory and a project whose memory does not fit this run are different facts.
  if (selected.length === 0) return { bundle: null, none: total === 0 ? "no-project-memory" : "none-selected" };
  const text = render(selected);
  // The cap is measured on the exact bytes ccloop will hash; an over-size bundle is dropped whole, never cut.
  if (Buffer.byteLength(text, "utf8") > MEMORY_BUNDLE_MAX_BYTES) return { bundle: null, error: "too-large" };
  return {
    bundle: {
      format: "ccloop-memory-v1",
      sha256: createHash("sha256").update(text, "utf8").digest("hex"),
      tokens: estimateMemoryTokens(text),
      ids: selected.map((record) => Number(record.ref)),
      text,
    },
  };
}

function exportForGoal(bin: string, cwd: string, env: NodeJS.ProcessEnv, timeout: number, goal: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = execFile(bin, ["export", "--json", "--current-for-run", "--query-stdin"],
      { cwd, env, encoding: "utf8", timeout, maxBuffer: CCMEM_MAX_BUFFER, killSignal: "SIGKILL" },
      (error, stdout) => { if (error === null) resolve(stdout); else reject(error); });
    // A child that exits without reading closes the pipe; its exit code is the reason worth recording, not EPIPE.
    child.stdin?.on("error", () => {});
    child.stdin?.end(goal);
  });
}

/** Our own code, the child's exit status or the errno; never a message, which holds the child's stderr. */
function failure(error: unknown): string {
  if (error instanceof MemoryError) return error.code;
  const { code, killed } = error as { code?: unknown; killed?: boolean };
  return `ccmem-failed:${typeof code === "number" || typeof code === "string" ? String(code) : killed === true ? "timeout" : "unavailable"}`;
}

export async function produceMemoryBundle(options: {
  ccmemBin: string; env: NodeJS.ProcessEnv; cwd: string; taskGoal: string; budgetTokens?: number; timeoutMs?: number;
}): Promise<MemoryBundleOutcome> {
  // The child runs in the target repository: a relative name would start whatever that repository holds.
  if (!isAbsolute(options.ccmemBin)) return { bundle: null, error: "ccmem-failed:ccmem-bin-not-absolute" };
  try {
    const stdout = await exportForGoal(options.ccmemBin, options.cwd, options.env, options.timeoutMs ?? CCMEM_TIMEOUT_MS, options.taskGoal);
    return memoryBundleOf(parseCcmemRunExport(stdout), options.budgetTokens);
  } catch (error) {
    return { bundle: null, error: failure(error) };
  }
}
