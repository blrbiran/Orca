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
