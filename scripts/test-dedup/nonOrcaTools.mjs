// Executables a test may start without blinding coverage (spec 2026-12-09 §3.1, review C3 refinement): they cannot run
// this repository's code. Anything else -- node, bin/orca, a script, fork, a Worker, a shell with metacharacters --
// marks the test file partially blind. Copied into the clone with the probe; imports nothing.
// ioreg: src/service/serviceLock.ts reads the machine id with it; the P0 census found it in 106 of 120 slow files.
export const NON_ORCA_TOOLS_LIST = ["git", "ps", "uptime", "lsof", "kill", "sysctl", "tar", "du", "rsync", "sleep", "true", "false", "cat", "ls", "which", "id", "ioreg"];
