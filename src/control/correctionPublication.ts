import type { Correction } from "../corrections/schema.js";
import { decisionEventSchema, overturnedEventSchema, type DecisionEvent } from "../ledger/schema.js";
import { git, type GitOptions } from "../scheduler/gitExec.js";
import { readLedgerAtCommit, type LedgerLine } from "./ledgerAtRef.js";
import { QUIET_GIT, unsetInheritedGitEnv } from "./workspace.js";

export function closesCorrection(value: unknown, closingId: string, correctionId: string): boolean {
  const row = fields(value);
  return row.ev === "decision" && row.id === closingId && Array.isArray(row.evidence) && row.evidence.includes(`correction ${correctionId}`);
}

function fields(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? value as Record<string, unknown> : {};
}

export type CorrectionPublication =
  | { state: "open" }
  | { state: "unavailable"; reason: "target" | "tree" | "closing" | "original" | "overturn" }
  | { state: "landed"; oid: string; original: DecisionEvent | null; decision: DecisionEvent };

export interface CorrectionPublicationItem {
  correction: Correction;
  repositoryPath: string | null;
  withdrawn: { by: string; at: string } | null;
  source: CorrectionPublication;
}

function add(index: Map<string, LedgerLine[]>, key: string, line: LedgerLine): void {
  const rows = index.get(key);
  if (rows === undefined) index.set(key, [line]);
  else rows.push(line);
}

function indexLedger(lines: LedgerLine[]) {
  const decisions = new Map<string, LedgerLine[]>();
  const edges = { correction: new Map<string, LedgerLine[]>(), run: new Map<string, LedgerLine[]>(), successor: new Map<string, LedgerLine[]>() };
  for (const line of lines) {
    const row = fields(line.value);
    if (row.ev === "decision" && typeof row.id === "string") add(decisions, row.id, line);
    if (row.ev === "overturned") {
      if (typeof row.correctionId === "string") add(edges.correction, row.correctionId, line);
      if (typeof row.run === "string") add(edges.run, row.run, line);
      if (typeof row.replacedBy === "string") add(edges.successor, row.replacedBy, line);
    }
  }
  return { decisions, edges };
}

export function correctionPublicationObserver(options?: GitOptions) {
  const reads = new Map<string, Map<string, Awaited<ReturnType<typeof readTarget>>>>();
  const trees = new Map<string, Map<string, ReturnType<typeof indexLedger>>>();
  const gitOptions: GitOptions = { ...options, env: {
    ...unsetInheritedGitEnv(), ...options?.env, GIT_NO_REPLACE_OBJECTS: "1", GIT_NO_LAZY_FETCH: "1",
  } };
  async function readTarget(repo: string, ref: string) {
    try {
      const oid = (await git(repo, [...QUIET_GIT, "show-ref", "--verify", "--hash", "--", ref], gitOptions)).trim();
      if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(oid) ||
          (await git(repo, [...QUIET_GIT, "cat-file", "-t", oid], gitOptions)).trim() !== "commit") return null;
      let repoTrees = trees.get(repo);
      if (repoTrees === undefined) trees.set(repo, repoTrees = new Map());
      let tree = repoTrees.get(oid);
      if (tree === undefined) {
        tree = indexLedger(await readLedgerAtCommit(repo, oid, gitOptions, { bytes: 32 * 1024 * 1024, blobs: 4096 }));
        repoTrees.set(oid, tree);
      }
      return { oid, ...tree };
    } catch {
      options?.signal?.throwIfAborted();
      return null;
    }
  }
  return async (repo: string, ref: string, correction: Correction, fixRunId: string): Promise<CorrectionPublication> => {
    let repoReads = reads.get(repo);
    if (repoReads === undefined) reads.set(repo, repoReads = new Map());
    let observed = repoReads.get(ref);
    if (observed === undefined) {
      observed = await readTarget(repo, ref);
      repoReads.set(ref, observed);
    }
    if (observed === null) return { state: "unavailable", reason: "tree" };
    const closingId = `${fixRunId}/1`;
    const closings = observed.decisions.get(closingId) ?? [];
    if (closings.length === 0) return { state: "open" };
    const closing = closings[0]!;
    const decision = decisionEventSchema.safeParse(closing.value);
    if (closings.length !== 1 || !decision.success || decision.data.run !== fixRunId || !closesCorrection(decision.data, closingId, correction.id)) {
      return { state: "unavailable", reason: "closing" };
    }
    const edges = [...new Set([
      ...observed.edges.correction.get(correction.id) ?? [],
      ...observed.edges.run.get(fixRunId) ?? [],
      ...observed.edges.successor.get(closingId) ?? [],
    ])];
    let original: DecisionEvent | null = null;
    if (correction.decisionId !== undefined) {
      const originals = observed.decisions.get(correction.decisionId) ?? [];
      const row = decisionEventSchema.safeParse(originals[0]?.value);
      if (originals.length !== 1 || !row.success) return { state: "unavailable", reason: "original" };
      original = row.data;
      const edge = overturnedEventSchema.safeParse(edges[0]?.value);
      if (edges.length !== 1 || edges[0]?.sourceFile !== closing.sourceFile || !edge.success || edge.data.id !== original.id || edge.data.correctionId !== correction.id ||
          edge.data.run !== fixRunId || edge.data.replacedBy !== closingId || original.id === closingId) {
        return { state: "unavailable", reason: "overturn" };
      }
    } else if (edges.length !== 0) return { state: "unavailable", reason: "overturn" };
    return { state: "landed", oid: observed.oid, original, decision: decision.data };
  };
}
