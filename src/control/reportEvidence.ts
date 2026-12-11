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
