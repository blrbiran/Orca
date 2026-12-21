// SQLite requires the partial-index predicate and the reader's term to match. Invalid JSON remains a candidate:
// the read must refuse it, not lose a possibly outstanding commitment just because it cannot decode that run.
const unknownUsageOf = (body: string) => `(json_extract(${body},'$.unknown.work')=1 OR json_extract(${body},'$.unknown.handoff')=1)`;
const inactiveCandidate = (body: string) => `CASE WHEN json_valid(${body}) THEN ${unknownUsageOf(body)} ELSE 1 END`;

export const installInactiveCommitmentsIndex = `CREATE INDEX IF NOT EXISTS runs_inactive_commitment_candidates
  ON runs(active) WHERE active=0 AND (${inactiveCandidate("body")});`;

const rows = "SELECT r.group_id,r.body,g.body AS gbody FROM runs r JOIN groups g ON g.id=r.group_id";
export const spendCommitmentRowsSql = `${rows} WHERE r.active=1
  UNION ALL ${rows} WHERE r.active=0 AND (${inactiveCandidate("r.body")})
    AND CASE WHEN ${unknownUsageOf("r.body")} THEN EXISTS(SELECT 1 FROM funded_allowances f WHERE f.run_id=r.id)
      ELSE 0 END`;
