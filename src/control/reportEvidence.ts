import { ControlError } from "./errors.js";
import type { CollectedReportEvidence, ExecutionPort, StartEnvelope } from "./executionPort.js";

interface EvidenceRefs<Ref> {
  events: ReadonlyArray<{ source: Ref }>;
  candidate: { artifacts: readonly Ref[]; handoff: Ref; stopProof: { source: Ref } | null } | null;
}

/** The order in which a report's evidence is verified and archived. Repeated refs are checked again. */
export function reportEvidenceRefs<Ref>(report: EvidenceRefs<Ref>): Ref[] {
  const refs = [...report.events.map((event) => event.source), ...(report.candidate?.artifacts ?? [])];
  if (report.candidate) refs.push(report.candidate.handoff);
  if (report.candidate?.stopProof) refs.push(report.candidate.stopProof.source);
  return refs;
}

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
