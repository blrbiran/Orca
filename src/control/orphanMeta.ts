/**
 * #670 orphan GC spec R2.4 / R3.8: the prefix of every `meta` key orphan GC writes (its compact record and its log). Both
 * reference scans -- the orphan planner's and the artifact holder scan -- skip these rows, or the pass's own bookkeeping
 * would hold every group it names. One constant, shared, tested once (tests/control/orphanReclaim.test.ts).
 */
export const ORPHAN_RECLAIM_META_PREFIX = "orphanReclaim";
