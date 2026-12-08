// Executables a test may start without blinding coverage (spec 2026-12-09 §3.1, review C3 refinement): they cannot run
// this repository's code. Anything else -- node, bin/orca, a script, fork, a Worker, a shell with metacharacters --
// marks the test file partially blind. Copied into the clone with the probe; imports nothing.
export const NON_ORCA_TOOLS_LIST = ["git", "ps", "uptime", "lsof", "kill", "sysctl", "tar", "du", "rsync", "sleep", "true", "false", "cat", "ls", "which", "id"];
