// Ruling (#670, 2026-12-22): the explicit destructive route requires a preview token. The old `expectFk` payload
// can carry an unreviewed, newly calculated selection, so even its well-formed variant must stop before the service.
import { mkdtemp, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { bindControlSocket, buildControlSocketApp } from "../../src/panel/controlSocket.js";
import { createOverviewFixtures } from "./controlOverviewFixtures.js";
import { createHarness } from "./fixtures/controlPanel.js";
import { overSocket } from "./fixtures/socketPanel.js";
import { loadScaledMs } from "../helpers/loadScale.js";

const h = createHarness();
afterAll(() => h.dispose());
const { panelFixture } = createOverviewFixtures(h);

describe("gc/orphans and an older CLI's expectFk (#670 preview binding)", () => {
  it("refuses the old destructive request before calling reclaim, even with a valid expectFk", async () => {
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
      const old = await overSocket(socketPath, "POST", "/api/control/gc/orphans", { "x-orca-client": "cli" }, { ...body, expectFk: [3, 4] });
      expect(old.status).toBe(409);
      expect(JSON.parse(old.text)).toMatchObject({ error: { code: "orphan-plan-required" } });
      expect(calls).toEqual([]);
      const malformed = await overSocket(socketPath, "POST", "/api/control/gc/orphans", { "x-orca-client": "cli" }, { ...body, expectFk: ["x"] });
      expect(malformed.status).toBe(400);
      expect(JSON.parse(malformed.text)).toMatchObject({ error: { code: "query-invalid" } });
    } finally { await bound.close(); }
  }, loadScaledMs(30_000));
});
