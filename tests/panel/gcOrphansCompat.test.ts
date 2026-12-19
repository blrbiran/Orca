// Spec 2026-12-18-orphan-gc-design.md R4.5 (#670): an older CLI still sends `expectFk` with `gc --orphans --apply`; the
// panel accepts it and ignores it (the open removes those rows), and still refuses a malformed one. Its answer keeps
// `fkRepair: []` because the older CLI's formatter reads its length.
import { mkdtemp, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { bindControlSocket, buildControlSocketApp } from "../../src/panel/controlSocket.js";
import { createOverviewFixtures } from "./controlOverviewFixtures.js";
import { createHarness } from "./fixtures/controlPanel.js";
import { overSocket } from "./fixtures/socketPanel.js";

const h = createHarness();
afterAll(() => h.dispose());
const { panelFixture } = createOverviewFixtures(h);

describe("gc/orphans and an older CLI's expectFk (#670 R4.5)", () => {
  it("accepts and ignores a valid expectFk, refuses a malformed one, and answers fkRepair: []", async () => {
    const { panel } = await panelFixture();
    const calls: unknown[][] = [];
    const service = {
      ...panel.service,
      orphanReclaimAvailable: () => true,
      reclaimOrphans: async (...args: unknown[]) => { calls.push(args); return { groups: [], fkRepair: [], notRepaired: [] }; },
    };
    const stateDir = await realpath(await mkdtemp(join(tmpdir(), "s")));
    const socketPath = join(stateDir, "control.sock");
    const bound = await bindControlSocket(buildControlSocketApp({ store: panel.store, epoch: panel.epoch, config: undefined as never, service: service as never }), socketPath);
    if (!("close" in bound)) throw new Error(`socket not bound: ${bound.code}: ${bound.detail}`);
    try {
      const body = { olderThanDays: 30, expect: [{ groupId: "g", revision: 1 }] };
      // Mutation: drop "expectFk" from the accepted keys -> 400 query-invalid, red.
      const old = await overSocket(socketPath, "POST", "/api/control/gc/orphans", { "x-orca-client": "cli" }, { ...body, expectFk: [3, 4] });
      expect(old.status).toBe(200);
      expect(JSON.parse(old.text)).toMatchObject({ schema: "orca-gc-orphans-v1", fkRepair: [] });
      expect(calls).toEqual([[{ olderThanDays: 30 }, [{ groupId: "g", revision: 1 }]]]);
      // Mutation: stop validating expectFk -> 200, red.
      const malformed = await overSocket(socketPath, "POST", "/api/control/gc/orphans", { "x-orca-client": "cli" }, { ...body, expectFk: ["x"] });
      expect(malformed.status).toBe(400);
      expect(JSON.parse(malformed.text)).toMatchObject({ error: { code: "query-invalid" } });
    } finally { await bound.close(); }
  }, 30_000);
});
