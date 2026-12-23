import { writeFile } from "node:fs/promises";
import { join } from "node:path";

export const TABLE = { schema: "ccloop-agents-table-v1", installations: { claude: { kind: "claude", command: ["/opt/claude"], version: "2.1.282", configDir: null, timeoutMs: 1_800_000, killGraceMs: 5_000 } } };

/** A stand-in ccloop answering `agents detect|validate` and `control …` from `<root>/script.json`; no real agent is probed. */
export async function writeFakeCcloop(root: string, script: Record<string, unknown> = {}): Promise<{ binary: string; scriptPath: string }> {
  const binary = join(root, "ccloop");
  const scriptPath = join(root, "script.json");
  await writeFile(scriptPath, JSON.stringify({ table: TABLE, ...script }));
  await writeFile(binary, `#!${process.execPath}
const fs = require("node:fs");
const script = JSON.parse(fs.readFileSync(${JSON.stringify(scriptPath)}, "utf8"));
const [a, b, c, d] = process.argv.slice(2);
if (a === "agents" && b === "detect") { process.stdout.write(script.detect ?? JSON.stringify({ schema: "ccloop-agents-detect-v1", table: script.table, candidates: {} })); process.exit(0); }
if (a === "agents" && b === "validate") { process.stdout.write(JSON.stringify([{ id: "claude", ok: script.validateOk !== false }]) + "\\n"); process.exit(script.validateOk === false ? 1 : 0); }
// Agent version auto-refresh spec 2026-10-20 §3.4: \`orca agent refresh\` asks ccloop's features and its observation of
// the table at \`d\`; \`script.observed\` is what each installation's --version answers (null: no answer), absent = as recorded.
if (a === "control" && (b === "features" || b === "agent-installation-observe") && c === "--agents") {
  process.stdin.resume(); process.stdin.on("end", () => {
    if (b === "features") { process.stdout.write(JSON.stringify(script.noUpdates ? { protocol: 1 } : { protocol: 1, agentInstallationUpdate: "v1" })); return; }
    const bytes = fs.readFileSync(d, "utf8"), installations = JSON.parse(bytes).installations, observed = script.observed ?? {};
    process.stdout.write(JSON.stringify({ schema: "orca-agent-detection-observation-v1", baseTableHash: require("node:crypto").createHash("sha256").update(bytes).digest("hex"), observedAt: "2026-10-20T00:00:00.000Z",
      installed: Object.entries(installations).map(([id, row]) => { const seen = Object.hasOwn(observed, id) ? observed[id] : row.version;
        return { id, kind: row.kind, command: row.command, recordedVersion: row.version, observedVersion: seen, realpath: seen === null ? null : row.command[0], status: seen === null ? "unavailable" : seen === row.version ? "current" : "changed" }; }) }));
  });
} else if (a === "control" && b === "capabilities" && c === "--agents") {
  let stdin = ""; process.stdin.on("data", (x) => { stdin += x; }); process.stdin.on("end", () => {
    const request = JSON.parse(stdin);
    if (request.agent === null) process.stdout.write(JSON.stringify({ protocol: 3, installations: [{ id: "claude", kind: "claude", defaults: { model: "claude-opus-5-5", contextWindow: "agent-default" }, contextOptions: ["agent-default", 1000000], version: "2.1.282" }] }));
    else if (script.driftFor === request.agent.agent) { process.stderr.write("agent-version-drift\\n"); process.exit(1); }
    // Single-call estimate (2026-09-28): ccloop's resolution answer now carries singleCallExecution beside capabilities (spec §4.4); fixture input only.
    else process.stdout.write(JSON.stringify({ protocol: 3, selection: { model: "claude-opus-5-5", contextWindow: "agent-default", ...request.agent }, configHash: "e".repeat(64), timeoutMs: 1800000, killGraceMs: 5000,
      capabilities: { usageObservation: "phase-end", budgetEnforcement: "soft", contextObservation: "unavailable", handoffControl: "durable", handoffExecution: "mechanical-in-run-v1", contextWindowTokens: null, requestBoundProof: null }, singleCallExecution: "v1" }));
  });
} else { process.stderr.write("unexpected " + process.argv.slice(2).join(" ") + "\\n"); process.exit(9); }
`, { mode: 0o700 });
  return { binary, scriptPath };
}
