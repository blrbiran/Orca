import type { FlagDef } from "./types.js";

/**
 * Tester #736: a flag that works only beside an explicit global flag. Help's usage line (help.ts flagUsage) and the
 * command's own refusal or `unknown` fact both read `requires` from the one definition here, so they cannot disagree.
 */
export const flagRequirement = (flag: FlagDef): string => `--${flag.name} requires --${flag.requires}`;

/** #670 Slot A: `group orphans --details` reads only a named control store (local/orphans.ts refuses without one). */
export const ORPHAN_DETAILS_FLAG: FlagDef = {
  name: "details", type: "boolean", requires: "control-state-dir",
  summary: "with an explicit --control-state-dir: report typed body diagnostics and each orphan's last recorded activity. Read-only, no discovery, no byte counts",
};

/** #670 Slot A: `doctor --storage` checks only a named control store (doctor.ts reports each check unknown without one). */
export const DOCTOR_STORAGE_FLAG: FlagDef = {
  name: "storage", type: "boolean", requires: "control-state-dir",
  summary: "run only orphan and SQLite foreign-key checks on an explicit --control-state-dir. Read-only, no service discovery; unknown if scope is missing or unreadable",
};
