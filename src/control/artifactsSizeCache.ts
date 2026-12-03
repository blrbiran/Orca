import { readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { directorySize } from "./diskUsage.js";

/**
 * Tester #468 (human ruling 2026-12-02: the default `orca status` warns past 1 GiB of artifacts). Walking
 * `<stateDir>/artifacts` on every status call is too slow, so the panel measures it at most once per interval, off its pump,
 * and leaves the answer here; status only reads this file. Written by the panel only, inside its own state directory
 * (which --control-state-dir / the environment redirects), mode 0600 through a temporary file and a rename: a failed write
 * leaves at most `artifacts-size.json.tmp` behind, and the previous answer (or none) stands.
 */
export const ARTIFACTS_SIZE_FILE = "artifacts-size.json";
export const ARTIFACTS_SIZE_INTERVAL_MS = 15 * 60_000;

export interface ArtifactsSize { bytes: number; truncated: boolean; at: number }

export async function measureArtifactsSize(stateDir: string, now: number): Promise<ArtifactsSize> {
  const { bytes, truncated } = await directorySize(join(stateDir, "artifacts"));
  const size: ArtifactsSize = { bytes, truncated, at: now };
  const path = join(stateDir, ARTIFACTS_SIZE_FILE);
  await writeFile(`${path}.tmp`, `${JSON.stringify(size)}\n`, { mode: 0o600 });
  await rename(`${path}.tmp`, path);
  return size;
}

/** The panel's last measurement; null when there is none or it cannot be read (status then says nothing). */
export async function readArtifactsSize(stateDir: string): Promise<ArtifactsSize | null> {
  try {
    const value = JSON.parse(await readFile(join(stateDir, ARTIFACTS_SIZE_FILE), "utf8")) as Partial<ArtifactsSize>;
    return typeof value.bytes === "number" && typeof value.at === "number" ? { bytes: value.bytes, truncated: value.truncated === true, at: value.at } : null;
  } catch { return null; }
}

/** One measurement at a time, the first at once, then at most once per `intervalMs`; a failure is written and retried next interval. */
export function createArtifactsSizer(stateDir: string, options: { intervalMs?: number; now?: () => number; log?: (line: string) => void } = {}) {
  const intervalMs = options.intervalMs ?? ARTIFACTS_SIZE_INTERVAL_MS, now = options.now ?? Date.now;
  const log = options.log ?? ((line: string) => { process.stderr.write(line); });
  let last: number | null = null, running: Promise<void> | null = null, stopped = false;
  return {
    maybeRun(): Promise<void> {
      if (running !== null) return running;
      if (stopped) return Promise.resolve();
      if (last !== null && now() - last < intervalMs) return Promise.resolve();
      last = now();
      running = measureArtifactsSize(stateDir, last).then(() => undefined, (error: unknown) => {
        log(`orca-control: artifacts size not measured: ${error instanceof Error ? error.message : String(error)}\n`);
      }).finally(() => { running = null; });
      return running;
    },
    /**
     * The panel's close: no measurement starts after this, and it resolves once the one in flight has written (or failed).
     * Without it a measurement the first pump started outlived close() and wrote into a state directory already being
     * removed (ENOTEMPTY in test teardown, 2026-12-03), or into one another process now holds.
     */
    stop(): Promise<void> {
      stopped = true;
      return running ?? Promise.resolve();
    },
  };
}
