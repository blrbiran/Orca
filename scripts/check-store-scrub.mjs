// Refactor spec 2026-12-07 C7: the release gate proves once that every record of this machine's control store hashes to
// its id and is canonical (`orca store scrub`, about 0.4 s, read-only). A machine without a store has nothing to prove,
// and says so. `ORCA_BIN` names another CLI (tests).
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

const run = spawnSync(process.env.ORCA_BIN || resolve("bin/orca"), ["store", "scrub", "--json"], { encoding: "utf8" });
let body = null;
try { body = JSON.parse(run.stdout).body; } catch { /* reported below with what it printed */ }
if (body?.error?.code === "store-scrub-no-store") {
  console.log(`store scrub: skipped, ${body.error.message}`);
} else if (run.status === 0 && Array.isArray(body?.problems) && body.problems.length === 0) {
  console.log(`store scrub: ${body.checked} records verified`);
} else {
  console.error(`store scrub failed (exit ${run.status}): ${body === null ? `${run.error?.message ?? ""}${run.stdout}${run.stderr}` : JSON.stringify(body.problems ?? body)}`);
  process.exit(1);
}
