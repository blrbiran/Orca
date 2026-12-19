import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { isAbsolute } from "node:path";
import type { MemoryRecord } from "./adapter.js";
import { CCMEM_TASK_EXPORT_MAX_BYTES, parseCcmemRunExport, parseCcmemTaskExport } from "./ccmemExport.js";

/**
 * Memory in runs spec (`2026-11-20-memory-in-runs-and-read-api-design.md` §4.1 and the §9 decisions): Orca produces
 * one bounded, deterministic bundle at A2 and freezes it into the run's envelope. ccloop verifies the sha256 and puts
 * the text into plan and execute only.
 *
 * The rules that matter here:
 * - the selection is a pure function of ccmem's answer (pinned, trust, updated_at, id), so a retry inside the run is
 *   byte-identical and two runs of the same task on the same store agree;
 * - only the target project's rows (#700: global rows are the person's session rules, not task knowledge);
 * - `retrieval_only` rows stay out, except an `orca-correction` row ("do not do that again" is exactly what the run
 *   needs);
 * - over the size cap the bundle is **dropped** with an error on the run, never truncated and never a refused envelope;
 * - a ccmem failure is recorded, never thrown: memory is an amplifier, not a prerequisite.
 */
export const MEMORY_BUNDLE_MAX_BYTES = 8192;
export const MEMORY_DEFAULT_BUDGET_TOKENS = 1200;
const CCMEM_TIMEOUT_MS = 30_000;
const CCMEM_MAX_BUFFER = 64 * 1024 * 1024;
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

/** The ranking: pinned first, then trust, then the most recently updated, then the numeric id (ties are stable). */
export function selectMemoryRows(rows: readonly MemoryRecord[], budgetTokens: number, preserveRank = false): MemoryRecord[] {
  const seen = new Set<string>();
  const ranked = rows
    // #700 (spec 2026-12-19-run-bundle-task-knowledge-design.md rev2 D1): a run gets the target project's knowledge only.
    // Global rows are the person's rules for working with an assistant ("reply in Chinese", how to report, how to
    // delegate) -- the same 15 for every task, precision 0.18 -- and a dispatched worker must not follow them.
    .filter((record) => record.scope === "project")
    .filter((record) => !record.tags.includes("retrieval_only") || record.tags.includes("orca-correction"))
    .filter((record) => (seen.has(record.ref) ? false : (seen.add(record.ref), true)));
  if (!preserveRank) ranked.sort((a, b) =>
      Number(b.pinned) - Number(a.pinned)
      || (b.trust ?? 0) - (a.trust ?? 0)
      || Date.parse(b.updatedAt) - Date.parse(a.updatedAt)
      || Number(a.ref) - Number(b.ref));
  const selected: MemoryRecord[] = [];
  for (const record of ranked) {
    const next = [...selected, record];
    if (estimateMemoryTokens(HEADER + next.map(renderRow).join("\n") + "\n") > budgetTokens) continue;
    selected.push(record);
  }
  return selected;
}

/**
 * The bundle for one ccmem answer, or the named reason there is none. `ranked`: the answer is ccmem's task-ranked
 * selection (ORCA_CCMEM_TASK_RECALL=1), kept in ccmem's order.
 */
export function memoryBundleOf(rows: readonly MemoryRecord[], budgetTokens = MEMORY_DEFAULT_BUDGET_TOKENS, ranked = false): MemoryBundleOutcome {
  const selected = selectMemoryRows(rows, budgetTokens, ranked);
  // #748 rev2 R2.2: "no project memory" only when ccmem's answer has no project row at all; project rows none of which
  // was selected (retrieval-only, over the budget, nothing relevant) are a different fact. Tester #751: a ranked answer
  // is already a selection, so its emptiness says nothing about the project's memory: always none-selected.
  if (selected.length === 0) {
    return { bundle: null, none: ranked || rows.some((record) => record.scope === "project") ? "none-selected" : "no-project-memory" };
  }
  const text = `${HEADER}${selected.map(renderRow).join("\n")}\n`;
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

function exportCurrent(bin: string, cwd: string, env: NodeJS.ProcessEnv, timeout: number, query?: string): Promise<string> {
  const argv = ["export", "--json", "--current-for-run"];
  if (query !== undefined) argv.push("--query-stdin");
  return new Promise((resolve, reject) => {
    let stdinFailed = false;
    const child = execFile(bin, argv, { cwd, env, encoding: "utf8", timeout,
      ...(query === undefined ? { maxBuffer: CCMEM_MAX_BUFFER } : { maxBuffer: CCMEM_TASK_EXPORT_MAX_BYTES, killSignal: "SIGKILL" }) },
      (error, stdout) => {
        if (stdinFailed) reject(new Error("ccmem task stdin unavailable"));
        else if (error === null) resolve(stdout);
        else reject(error);
      });
    if (query !== undefined) {
      child.stdin?.on("error", () => { stdinFailed = true; child.kill("SIGKILL"); });
      child.stdin?.end(query);
    }
  });
}

/** Project and global rows describe the same ccmem read instant. The frozen bundle's wire stays unchanged. */
export async function produceMemoryBundle(options: {
  ccmemBin: string; env: NodeJS.ProcessEnv; cwd: string; budgetTokens?: number; timeoutMs?: number; taskGoal?: string;
}): Promise<MemoryBundleOutcome> {
  const ranked = options.env.ORCA_CCMEM_TASK_RECALL === "1";
  if (ranked && !isAbsolute(options.ccmemBin)) return { bundle: null, error: "ccmem-failed:ccmem-task-bin-invalid" };
  const goal = options.taskGoal;
  if (ranked && (!goal?.trim() || goal.includes("\0") || Buffer.byteLength(goal) > 16 * 1024)) {
    return { bundle: null, error: "ccmem-failed:ccmem-task-query-invalid" };
  }
  try {
    const stdout = await exportCurrent(options.ccmemBin, options.cwd, options.env, options.timeoutMs ?? CCMEM_TIMEOUT_MS, ranked ? goal : undefined);
    return memoryBundleOf(ranked ? parseCcmemTaskExport(stdout) : parseCcmemRunExport(stdout),
      options.budgetTokens ?? MEMORY_DEFAULT_BUDGET_TOKENS, ranked);
  } catch (error) {
    if (ranked) {
      const code = (error as { code?: unknown }).code;
      // Neither a subprocess diagnostic nor a malformed row may make private goal bytes durable.
      return { bundle: null, error: code === "ccmem-failed:ccmem-task-export-unsupported" || code === "ccmem-failed:ccmem-task-export-invalid"
        ? code : "ccmem-failed:ccmem-task-memory-unavailable" };
    }
    const code = String((error as { code?: unknown }).code ?? (error as Error).message);
    return { bundle: null, error: (code.startsWith("ccmem-failed:") ? code : `ccmem-failed:${code}`).slice(0, 120) };
  }
}