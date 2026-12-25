import { ControlError } from "./errors.js";
import type { CollectedReportEvidence, ExecutionPort, StartEnvelope } from "./executionPort.js";

/** The compatibility path is only for generic ports with no bound reader, never a retry of a refused read. */
export async function collectReportEvidence(port: ExecutionPort, input: StartEnvelope, afterSeq: number, allowScoped = false): Promise<CollectedReportEvidence> {
  if (port.collectWithEvidence !== undefined) return port.collectWithEvidence(input, afterSeq, allowScoped);
  if (!port.readEvidence) throw new ControlError("control-evidence-unavailable");
  return { report: await port.collect(input, afterSeq), readEvidence: (ref) => port.readEvidence(ref) };
}

/** Keep the report's outcome (or original refusal) even when its reader fails to close. */
export async function closeReportEvidence(reader: CollectedReportEvidence, runId: string): Promise<void> {
  try { await reader.close?.(); }
  catch (error) {
    process.stderr.write(`orca-driver: ${runId}: evidence reader close failed: ${error instanceof Error ? error.message : String(error)}\n`);
  }
}

/** Spec 2026-12-25-collect-ahead-design.md: how many reports a round reads ahead of the visit it is in. */
export const COLLECT_AHEAD = 4;
/** What a visit of this run would ask now; `key` names the question, so an answer to another one is never used. */
export interface EarlyRead { key: string; read(): Promise<CollectedReportEvidence> }

/**
 * The reports of a round's next runs, read before their visits. `plan` answers null for a run that reads for itself. A read
 * keeps its place until it has ended and its visit has taken or refused it. A failed one is dropped: the visit asks itself.
 * A run whose visit has come is never read here, so its own question fails as it always did.
 */
export function reportsAhead(order: readonly string[], plan: (runId: string) => EarlyRead | null, mayStart: () => boolean = () => true) {
  const held = new Map<string, { key: string; ended: Promise<CollectedReportEvidence | null> }>();
  let next = 0;
  const fill = (): void => {
    for (; next < order.length && held.size < COLLECT_AHEAD && mayStart(); next++) {
      const early = plan(order[next]!);
      if (early !== null) held.set(order[next]!, { key: early.key, ended: early.read().catch(() => null) });
    }
  };
  return {
    /** The run's report if it answers what the visit would ask now, else null. The caller uses it before any await. */
    async arrive(runId: string): Promise<CollectedReportEvidence | null> {
      next = Math.max(next, order.indexOf(runId) + 1);
      const mine = held.get(runId);
      if (mine === undefined) { fill(); return null; }
      const report = await mine.ended;
      held.delete(runId);
      fill();
      if (report === null) return null;
      if (plan(runId)?.key === mine.key) return report;
      await closeReportEvidence(report, runId);
      return null;
    },
    /** Ends every read no visit took. */
    async close(): Promise<void> {
      next = order.length;
      await Promise.all([...held].map(async ([runId, { ended }]) => { const report = await ended; if (report !== null) await closeReportEvidence(report, runId); }));
    },
  };
}
