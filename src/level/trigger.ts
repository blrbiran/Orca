import { levelOf } from "./types.js";
import type { NoReading, Reading } from "./types.js";

/** Resolved thresholds, in tokens of context-window occupancy. */
export interface Thresholds {
  t1: number;
  t2: number;
}
/** A configured threshold: absolute tokens, or a share of the reading's model window. */
export type Threshold = number | { fraction: number };
export interface ConfiguredThresholds {
  t1: Threshold;
  t2: Threshold;
}
export type Band = 0 | 1 | 2;
export interface Covering {
  path: string;
  band: 1 | 2;
}
export type Decision = { kind: "silent" } | { kind: "write" | "inform" | "breach" | "no-reading"; text: string };

export interface ChainMode {
  exitCheckpointPath: string | null;
}
export const CHAIN_ASK =
  'This session runs in an unattended chain: write an exit checkpoint with "chain": {"status": "continue", "why": "<one sentence>"} now, then end this session.';

function tokensOf(threshold: Threshold, windowTokens: number): number {
  return typeof threshold === "number" ? threshold : Math.round(threshold.fraction * windowTokens);
}

export function effectiveThresholds(reading: Reading, configured: ConfiguredThresholds): Thresholds {
  const usable = reading.windowTokens - (reading.compactionReserveTokens ?? 0);
  return {
    t1: Math.min(tokensOf(configured.t1, reading.windowTokens), usable),
    t2: Math.min(tokensOf(configured.t2, reading.windowTokens), usable),
  };
}

const windowText = (reading: Reading): string =>
  `${reading.windowTokens} tokens${reading.windowAssumedFrom === undefined ? "" : ` (assumed from ${reading.windowAssumedFrom} in level.json)`}`;

// When the window pulls T1 and T2 together, a level at T1 is also at T2 and lands in band 2 (spec 4).
export function bandOf(level: number, effective: Thresholds): Band {
  if (level >= effective.t2) return 2;
  if (level >= effective.t1) return 1;
  return 0;
}

export function decide(
  input: Reading | NoReading,
  configured: ConfiguredThresholds,
  covering: Covering | null,
  writeCommand: string,
  chain?: ChainMode,
): Decision {
  if (input.kind === "no-reading") {
    return { kind: "no-reading", text: `orca level: no reading — ${input.reason}` };
  }
  const effective = effectiveThresholds(input, configured);
  const level = levelOf(input);
  const band = bandOf(level, effective);

  // D-launch spec §3.2 (plan PC-10): in a chain nobody decides when to switch, so T1 is the handoff. An exit
  // checkpoint already at HEAD is announced at any band; a mid-session checkpoint covers nothing here (review I9).
  if (chain !== undefined) {
    const chainHead = `orca level: ${level} of ${windowText(input)} (T1 ${effective.t1}, T2 ${effective.t2})`;
    if (chain.exitCheckpointPath !== null) {
      return { kind: "inform", text: `${chainHead}. The exit checkpoint for this session is at ${chain.exitCheckpointPath}: end this session now.` };
    }
    if (band === 0) return { kind: "silent" };
    if (band === 2) return { kind: "breach", text: `${chainHead} is past T2, the session limit. ${CHAIN_ASK} ${writeCommand}` };
    return { kind: "write", text: `${chainHead}. ${CHAIN_ASK} ${writeCommand}` };
  }

  if (band === 0) return { kind: "silent" };

  // AGENTS.md Rule 6 (2026-12-19 ruling, tester #709): T1 and T2 are checkpoint triggers, not stop lines. A band that
  // already has its checkpoint needs nothing, so the hook says nothing (every tool call would otherwise repeat it);
  // past T2 the agent writes the band-2 checkpoint, discloses the overrun once, and keeps working unless the person
  // asks for a new session.
  if (covering !== null && covering.band >= band) return { kind: "silent" };
  const head = `orca level: ${level} of ${windowText(input)} (T1 ${effective.t1}, T2 ${effective.t2})`;
  if (band === 2) {
    return {
      kind: "breach",
      text: `${head} is past T2. Write a checkpoint (it records this overrun), tell the person once, and keep working unless they ask for a new session. ${writeCommand}`,
    };
  }
  return { kind: "write", text: `${head}. Write a checkpoint now. ${writeCommand}` };
}
