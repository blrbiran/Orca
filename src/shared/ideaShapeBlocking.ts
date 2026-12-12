/**
 * #640 disposition (2026-12-12): one predicate decides whether a quoted-signature finding blocks acceptance, so the
 * server, the CLI and the Web cannot disagree. Ordinary quoted examples and the low-confidence kinds stay advisory; an
 * explicit export (`affirmedExport`) omitted from the agreement blocks. Browser-safe: the Web imports this file.
 */
export interface BlockingIdeaShapeFinding {
  kind: "changed" | "mixed" | "unstated" | "not-mentioned" | "statement-only" | "limit";
  affirmedExport?: true;
}

export function blocksAcceptance(finding: BlockingIdeaShapeFinding): boolean {
  return finding.kind === "changed" || (finding.kind === "unstated" && finding.affirmedExport === true);
}
