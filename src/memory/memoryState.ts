/**
 * Run memory state (spec 2026-12-19-run-memory-state-design.md, #748): why a task run carries no memory bundle. Decided
 * once, when the run is prepared, in this precedence (rev2 R2.3): not-configured, no-prompt, dir-project, multi-dir (its
 * own preparation path), agent-unsupported, then ccmem's answer (no-project-memory, none-selected). A leaf module: the
 * drive record, the run view and `orca run show` all take the reasons and their words from here.
 */
export const MEMORY_NONE_REASONS = ["not-configured", "no-prompt", "dir-project", "multi-dir", "agent-unsupported", "no-project-memory", "none-selected"] as const;
export type MemoryNoneReason = (typeof MEMORY_NONE_REASONS)[number];

const WORDS: Readonly<Record<MemoryNoneReason, string>> = {
  "not-configured": "Orca has no ccmem configured",
  "no-prompt": "a saved-result run builds no prompt",
  "dir-project": "a dir project has no key ccmem can match",
  "multi-dir": "Orca does not send memory to multi-directory runs yet",
  "agent-unsupported": "this ccloop cannot take memory",
  "no-project-memory": "ccmem has no memory for this project yet",
  "none-selected": "this project's memory has none that fits this run",
};

/** The run view's memory state (controlViews.ts), as `orca run show` prints it. */
export type RunMemoryView =
  | { attached: { ids: number[]; tokens: number }; confirmation: "confirmed" | "pending" | "not-confirmed" }
  | { none: MemoryNoneReason }
  | { error: string };

/** The one wording of a run's memory state (rev2 R2.5, invariant I4). */
export function runMemoryLine(memory: RunMemoryView): string {
  if ("none" in memory) return `memory: none (${memory.none}: ${WORDS[memory.none]})`;
  if ("error" in memory) return `memory: failed (${memory.error})`;
  const { ids, tokens } = memory.attached;
  const confirmed = memory.confirmation === "confirmed" ? "" : memory.confirmation === "pending" ? ", not yet confirmed by ccloop" : ", ccloop never confirmed it";
  // Tester #751: the record keeps no scope and runs frozen before #700 carried global rows, so the words claim none.
  return `memory: ${ids.length} ${ids.length === 1 ? "memory" : "memories"} attached (ids ${ids.join(", ")}; ${tokens} tokens${confirmed})`;
}
