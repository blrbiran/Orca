import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { controlCommandPath, type ControlAction } from "../../web/src/controlApi.js";
import { CONTROL_COMMAND_PATHS } from "../../src/shared/controlCommandPaths.js";

/**
 * S1 batch 2e (#644): the browser's verb -> URL table is data, not a 64-case switch beside the server's own route list.
 *
 * The oracle was frozen from the switch *before* the move (`docs/research/evidence/644-web-paths.json`): every verb's
 * answer with one fixture (`paths`) and with a second fixture whose ids `encodeURIComponent` changes (`encoded`). Two
 * arms matter: without the encoding arm a substitution that skipped `segment()` would stay green, and the first
 * fixture alone could not tell two task-scoped templates apart when it left `taskId` undefined.
 *
 * The table itself is generated from `src/panel/operations.ts` by `scripts/materialize-web-paths.mts`; the checker in
 * the gate (`--check`) proves it is fresh, the mutation named in the plan (swap two verbs' templates) proves this file
 * reads the table rather than a copy.
 */
const oracle = JSON.parse(readFileSync(resolve(import.meta.dirname, "../../docs/research/evidence/644-web-paths.json"), "utf8")) as {
  group: string;
  task: string;
  correction: string;
  paths: Array<{ verb: string; path: string }>;
  encoded: Array<{ verb: string; path: string }>;
};

const PLAIN = { groupId: oracle.group, taskId: oracle.task, expectedRevision: 0, payload: { correctionId: oracle.correction } };
const ENCODED = { groupId: "g/probe x", taskId: "t/1", expectedRevision: 0, payload: { correctionId: "c#1" } };
const actionFor = (verb: string, fields: typeof PLAIN): ControlAction => ({ verb, ...fields }) as unknown as ControlAction;

describe("the browser's command path comes from the descriptor's route templates (#644 S1 batch 2e)", () => {
  it("answers every frozen verb with the frozen path, for the plain fixture", () => {
    const answers = oracle.paths.map(({ verb }) => ({ verb, path: controlCommandPath(actionFor(verb, PLAIN)) }));
    expect(answers).toEqual(oracle.paths);
  });

  it("encodes the ids it substitutes, for a fixture with characters encodeURIComponent changes", () => {
    const answers = oracle.encoded.map(({ verb }) => ({ verb, path: controlCommandPath(actionFor(verb, ENCODED)) }));
    expect(answers).toEqual(oracle.encoded);
  });

  it("has a table row for every frozen verb, and the table is the descriptor's single-route verbs", () => {
    for (const { verb } of oracle.paths) expect(CONTROL_COMMAND_PATHS, verb).toHaveProperty([verb]);
    // Non-vacuous: the descriptor has more single-route verbs than the browser sends, and the three dual-route verbs
    // (`set-check-settings`, `set-scheduled-check`, `set-flow-settings`) are the only ones left out.
    expect(Object.keys(CONTROL_COMMAND_PATHS).length).toBeGreaterThan(oracle.paths.length);
    for (const verb of ["set-check-settings", "set-scheduled-check", "set-flow-settings"]) {
      expect(CONTROL_COMMAND_PATHS, verb).not.toHaveProperty([verb]);
    }
  });
});
