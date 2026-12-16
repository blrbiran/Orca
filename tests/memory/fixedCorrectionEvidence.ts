import { readLedgerAtRef, type LedgerLine } from "../../src/control/ledgerAtRef.js";
import { projectKeyOf } from "../../src/corrections/projectKey.js";
import type { Correction } from "../../src/corrections/schema.js";
import { correctionMemoryText } from "../../src/memory/correctionExport.js";
import { git, type GitOptions } from "../../src/scheduler/gitExec.js";

interface Observation {
  repo: string;
  ref: string;
  correction: Correction;
  fixRunId: string;
  gitOptions: GitOptions;
  afterResolve?: (oid: string) => void;
}

interface Source<OID = string | null> {
  projectKey: string;
  ref: string;
  oid: OID;
  correctionId: string;
  fixRunId: string;
}

type Result =
  | { state: "unresolved" | "unreadable" | "ambiguous" | "open"; source: Source }
  | { state: "closed"; source: Source<string>; content: string };

type LedgerRow = { ev?: unknown; id?: unknown; evidence?: unknown; question?: unknown; chose?: unknown };
function decisions(lines: LedgerLine[], id: string): LedgerRow[] {
  return lines.flatMap(({ value }) => {
    if (value === null || typeof value !== "object") return [];
    const row = value as LedgerRow;
    return row.ev === "decision" && row.id === id ? [row] : [];
  });
}

/** Offline witness only. The moving ref is used once, and the shared ledger reader then reads the selected tree. */
export async function observeCorrectionSource(input: Observation): Promise<Result> {
  const { repo, ref, correction, fixRunId, gitOptions } = input;
  const named = { projectKey: correction.projectKey, ref, correctionId: correction.id, fixRunId };
  let oid: string;
  try {
    oid = (await git(repo, ["rev-parse", "--verify", "--quiet", "--end-of-options", `${ref}^{commit}`], gitOptions)).trim();
  } catch (error) {
    const state = (error as { code?: unknown }).code === 1 ? "unresolved" : "unreadable";
    return { state, source: { ...named, oid: null } };
  }
  input.afterResolve?.(oid);

  const source = { ...named, oid };
  let lines: LedgerLine[] | null;
  try {
    if (await projectKeyOf(repo, gitOptions) !== named.projectKey) return { state: "unreadable", source };
    lines = await readLedgerAtRef(repo, oid, gitOptions);
  } catch {
    return { state: "unreadable", source };
  }
  if (lines === null) return { state: "unreadable", source };

  const closing = decisions(lines, `${fixRunId}/1`);
  const original = correction.decisionId === undefined ? [] : decisions(lines, correction.decisionId);
  if (closing.length > 1 || original.length > 1) return { state: "ambiguous", source };
  const evidence = closing[0]?.evidence;
  if (!Array.isArray(evidence) || !evidence.includes(`correction ${correction.id}`)) return { state: "open", source };
  if (correction.decisionId === undefined) return { state: "closed", source, content: correctionMemoryText(correction, null) };
  const target = original[0];
  if (typeof target?.question !== "string" || typeof target.chose !== "string") return { state: "unreadable", source };
  return { state: "closed", source, content: correctionMemoryText(correction, { question: target.question, chose: target.chose }) };
}
