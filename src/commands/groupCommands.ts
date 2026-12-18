/**
 * Tester #727: a hint names the groups it is about -- `orca group archive g1; orca group archive g2 (and 5 more)` -- not a
 * `<groupId>` placeholder the reader has to look up. One rendering for every hint that lists groups.
 */
export function groupCommands(command: string, groupIds: readonly string[], shown = 3): string {
  const ids = [...new Set(groupIds)];
  const listed = ids.slice(0, shown).map((id) => `${command} ${id}`).join("; ");
  return ids.length > shown ? `${listed} (and ${ids.length - shown} more)` : listed;
}
