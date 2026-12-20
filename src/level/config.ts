import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import type { ConfiguredThresholds, Threshold } from "./trigger.js";

/**
 * Spec 2026-12-20-dev-checkpoints-outside-repo D1 (#709): the thresholds are the person's, not a repository's. One file
 * for every repository whose settings run the level hook; ORCA_DEV_DIR redirects it (Rule 17).
 */
export const devDir = (env: NodeJS.ProcessEnv): string => env.ORCA_DEV_DIR || join(env.HOME || homedir(), ".orca", "dev");
export const levelConfigPath = (env: NodeJS.ProcessEnv): string => join(devDir(env), "level.json");
// Context-window occupancy (AGENTS.md Rule 6), as shares of the reading's model window so a smaller window
// keeps both bands (#709): on the 1M window these were tuned on they are 330,000 and 450,000. Changing the
// cadence is a change to the person's level.json, not a judgment call (D spec 4).
export const DEFAULT_THRESHOLDS: ConfiguredThresholds = { t1: { fraction: 0.33 }, t2: { fraction: 0.45 } };

export interface LevelConfig extends ConfiguredThresholds {
  windows: Record<string, number>;
}

export class LevelConfigRejection extends Error {}

// A key replaces its default whole: tokens ({"t1": 330000}) or a window share ({"t1": {"fraction": 0.33}}).
const ThresholdSchema = z.union([
  z.number().int().positive(),
  z.object({ fraction: z.number().gt(0).max(1) }).strict(),
]);

const ConfigSchema = z
  .object({
    t1: ThresholdSchema.optional(),
    t2: ThresholdSchema.optional(),
    windows: z.record(z.string().min(1), z.number().int().positive()).optional(),
  })
  .strict();

export async function loadLevelConfig(env: NodeJS.ProcessEnv): Promise<LevelConfig> {
  const file = levelConfigPath(env);
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return { ...DEFAULT_THRESHOLDS, windows: {} };
    throw new LevelConfigRejection(`${file} cannot be read: ${(err as Error).message}`);
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new LevelConfigRejection(`${file} is not JSON`);
  }
  const parsed = ConfigSchema.safeParse(raw);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`).join("; ");
    throw new LevelConfigRejection(`${file}: ${issues}`);
  }
  const t1 = parsed.data.t1 ?? DEFAULT_THRESHOLDS.t1;
  const t2 = parsed.data.t2 ?? DEFAULT_THRESHOLDS.t2;
  // Mixed forms are only comparable per window; where T1 meets T2 there, band 2 wins (trigger.bandOf).
  if (typeof t1 === typeof t2 && magnitude(t1) >= magnitude(t2)) {
    throw new LevelConfigRejection(`${file}: t1 (${JSON.stringify(t1)}) must be below t2 (${JSON.stringify(t2)})`);
  }
  return { t1, t2, windows: parsed.data.windows ?? {} };
}

function magnitude(threshold: Threshold): number {
  return typeof threshold === "number" ? threshold : threshold.fraction;
}
