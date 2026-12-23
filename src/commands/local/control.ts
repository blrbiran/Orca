import { readFileSync } from "node:fs";
import type { StreamHandler } from "../types.js";

/** `orca control get|send`: today's grammar, unchanged (spec §4). */
export function runControl(action: "get" | "send"): StreamHandler {
  return async (args, io) => {
    const { runControlCommand } = await import("../../entry/controlCommand.js");
    return runControlCommand([action, ...(args.raw ?? [])], io.env, { write: io.stdout, readFile: (path) => readFileSync(path, "utf8") });
  };
}
