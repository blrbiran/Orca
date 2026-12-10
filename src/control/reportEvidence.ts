import type { ExecutionReport } from "./executionPort.js";
import type { ArtifactRef } from "./types.js";

/** The order in which a report's evidence is verified and archived. Repeated refs are checked again. */
export function reportEvidenceRefs(report: Pick<ExecutionReport, "events" | "candidate">): ArtifactRef[] {
  const refs = [...report.events.map((event) => event.source), ...(report.candidate?.artifacts ?? [])];
  if (report.candidate) refs.push(report.candidate.handoff);
  if (report.candidate?.stopProof) refs.push(report.candidate.stopProof.source);
  return refs;
}
