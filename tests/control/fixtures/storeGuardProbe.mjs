import { spawnSync } from "node:child_process";
import { copyFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

const [mode, path, outputDir] = process.argv.slice(2);

if (mode === "write") {
  const db = new DatabaseSync(path);
  try {
    db.exec("PRAGMA busy_timeout=300; BEGIN IMMEDIATE");
    db.prepare("INSERT INTO meta(key,value) VALUES ('guard-probe','written')").run();
    db.exec("COMMIT");
    process.stdout.write(JSON.stringify({ wrote: true }));
  } catch (error) {
    process.stdout.write(JSON.stringify({ wrote: false, errcode: error.errcode }));
  } finally { db.close(); }
} else {
  const { snapshotStore } = await import("../../../src/control/storeSnapshot.ts");
  const live = join(path, "control.sqlite");
  if (mode === "inode") copyFileSync(live, `${live}.next`);
  const originalExec = DatabaseSync.prototype.exec;
  let writer;
  DatabaseSync.prototype.exec = function (sql) {
    if (mode === "unavailable" && sql === "BEGIN") throw new Error("guard unavailable");
    if (sql.startsWith("VACUUM INTO ")) {
      if (mode === "sidecar") {
        writeFileSync(`${live}-shm`, "fixture", { flag: "wx", mode: 0o600 });
      } else if (mode === "snapshot") {
        const result = spawnSync(process.execPath, [fileURLToPath(import.meta.url), "write", live], { encoding: "utf8", timeout: 5000 });
        if (result.status !== 0) throw new Error(result.error?.message ?? result.stderr);
        writer = JSON.parse(result.stdout);
      }
    }
    const result = originalExec.call(this, sql);
    if (mode === "inode" && sql.startsWith("VACUUM INTO ")) {
      renameSync(live, `${live}.previous`);
      renameSync(`${live}.next`, live);
    }
    return result;
  };
  try {
    const snap = snapshotStore(path, outputDir, { name: mode });
    process.stdout.write(JSON.stringify({ snap, writer }));
  } finally { DatabaseSync.prototype.exec = originalExec; }
}
