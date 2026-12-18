/**
 * #720 (squash landing spec rev 2, N2): whether a commit message carries `line` as a whole line, exactly as Orca wrote it
 * (unindented, untrimmed). One rule for every reader that recognises Orca's own commits by a trailer: the driver's
 * landing (`Orca-Run: <runId>`, findLanding) and dir placement's adopted edit (`Orca-Resolution: <id>`).
 */
export function hasTrailerLine(body: string, line: string): boolean {
  return body.split("\n").includes(line);
}
