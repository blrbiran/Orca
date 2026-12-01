import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { PanelRejection } from "../panel/rejection.js";
import { distFingerprint } from "./distStamp.js";
import { acquirePanelLock, removePanelJsonIfOurs, writePanelJson } from "./instance.js";
import { LOG_KEEP, LOG_MAX_BYTES, rotateLogs } from "./logRotate.js";
import type { ServiceIo } from "./manager.js";
import { servicePaths } from "./paths.js";
import { ensurePrivateDir } from "./privateFiles.js";
import { processStartTime } from "./processInfo.js";
import { ServiceRejection } from "./rejection.js";

/** The checkout this code runs from: dist/service/ (or src/service/ under tsx) sits two levels below it. */
const checkoutRoot = (): string => join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const orcaVersion = (): string =>
  (JSON.parse(readFileSync(join(checkoutRoot(), "package.json"), "utf8")) as { version: string }).version;

/** Tester #611: what panel.json records about the code this panel loaded -- its checkout and that dist's fingerprint. */
export function loadedCode(checkout: string): { checkout: string; dist?: string } {
  const dist = distFingerprint(checkout);
  return dist === null ? { checkout } : { checkout, dist };
}

/** Spec §5/§6: what the service manager runs. Lock → rotate logs → panel → panel.json → (closed) → remove panel.json → release. */
export async function runServicePanel(args: string[], env: NodeJS.ProcessEnv, io: ServiceIo): Promise<number> {
  try {
    const paths = servicePaths(env);
    ensurePrivateDir(paths.panelDir);
    const startTime = processStartTime(process.pid);
    if (startTime === null) { io.stderr("orca-panel: cannot read this process's start time (ps -o lstart=); not taking the lock\n"); return 1; }
    const self = { pid: process.pid, startTime };
    const lock = acquirePanelLock(paths.lockFile, self, { startTimeOf: processStartTime });
    if (lock.kind === "held") {
      // Spec §5: exit 0 parks the job under launchd (SuccessfulExit:false) and is success under systemd (D1).
      io.stderr(`orca-panel: another panel (pid ${lock.holder.pid}) holds ${paths.lockFile}; this one exits\n`);
      return 0;
    }
    try {
      // Only the holder rotates: a losing instance must not copy-truncate the live panel's logs.
      rotateLogs([paths.outLog, paths.errLog], { maxBytes: LOG_MAX_BYTES, keep: LOG_KEEP });
      const version = orcaVersion();
      // Tester #611: fingerprint the dist before the panel module loads it, so a build that lands while the panel starts
      // reads as stale rather than as the one loaded.
      const loaded = loadedCode(checkoutRoot());
      const { panelReadyLines, startPanelFromArgs } = await import("../panel/server.js");
      const started = await startPanelFromArgs(args, { service: true });
      try {
        writePanelJson(paths.panelJson, { ...self, url: started.url, socketPath: started.socketPath, version, ...loaded });
        const lines = panelReadyLines(started);
        io.stdout(lines.stdout);
        io.stderr(lines.stderr);
      } catch (error) {
        // Spec §5: the lock is released below, so a bound panel must not outlive it -- it would hold the port unseen.
        await started.close();
        throw error;
      }
      await started.closed;
      removePanelJsonIfOurs(paths.panelJson, process.pid);
      return 0;
    } finally { lock.release(); }
  } catch (error) {
    if (error instanceof PanelRejection || error instanceof ServiceRejection) {
      io.stderr(`rejected: ${error.code}: ${error.message}\n`);
      return error instanceof PanelRejection ? error.exitCode : 1;
    }
    throw error;
  }
}
