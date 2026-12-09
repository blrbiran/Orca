import { DatabaseSync } from "node:sqlite"; import { mkdtempSync } from "node:fs"; import { join } from "node:path";
import { initialSchema } from "/Users/biran/code/skills/orca/Orca/src/control/migrations.ts";
const root = mkdtempSync(join(process.env.TMPDIR!, "ddl-"));
console.log("schema bytes", initialSchema.length, "statements~", initialSchema.split(";").length);
for (const [label, pragmas] of [["file FULL+DELETE (prod)", "PRAGMA synchronous=FULL; PRAGMA journal_mode=DELETE; PRAGMA auto_vacuum=INCREMENTAL;"], ["file OFF", "PRAGMA synchronous=OFF; PRAGMA journal_mode=DELETE; PRAGMA auto_vacuum=INCREMENTAL;"], ["file FULL+WAL", "PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA auto_vacuum=INCREMENTAL;"], ["memory", ""]] as const) {
  const ts: number[] = [];
  for (let i = 0; i < 8; i++) { const db = new DatabaseSync(label === "memory" ? ":memory:" : join(root, `${label.replace(/\W/g, "")}-${i}.db`)); if (pragmas) db.exec(pragmas); const a = performance.now(); db.exec("BEGIN IMMEDIATE"); db.exec(initialSchema); db.exec("COMMIT"); ts.push(performance.now() - a); db.close(); }
  ts.sort((a, b) => a - b); console.log(label.padEnd(26), "p50", ts[4].toFixed(1), "ms");
}
