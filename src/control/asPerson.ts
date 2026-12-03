/**
 * Tester #609: a command Orca prints for a person to copy, whose CLI row is `access: "token"` (registry.ts; the verbs
 * humanOnly.ts SOCKET_TIER calls `token`), is refused on the socket without the person token, with
 * `control-person-token-required`. Every such command line a hint, `next:` or refusal assembles goes through here, so the
 * flag is spelled once. tests/control/asPerson.test.ts scans the sources for a token command printed any other way.
 */
export function asPerson(command: string): string {
  return `${command} --as-person`;
}
