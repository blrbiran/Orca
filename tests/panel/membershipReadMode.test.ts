import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { expect, it } from "vitest";
import { boot, overSocket, untrackSocketPanel, useSocketPanels, workspace } from "./fixtures/socketPanel.js";

useSocketPanels();

// Tester #671: the setting takes effect without a restart. `readMode` is the path reads take: `indexed` once the pump has
// built the projection; off, the pump removes it (health drops `derived`), and on again it is rebuilt before reads use it.
// A fast wake interval lets the pump's turns run within the bounded wait.
it("the configured membership reader takes effect at once, without a restart (tester #671)", async () => {
  const w = await workspace();
  const fast = ["--control-wake-ms", "20"];
  let panel = await boot(w, fast);
  const get = async (path: string) => {
    const response = await overSocket(panel.socketPath!, "GET", `/api/control/${path}`);
    expect(response.status, response.text).toBe(200);
    return JSON.parse(response.text);
  };
  const set = async (mode: "on" | "off") => {
    const { revision, maxRunningGroups } = await get("orchestration");
    const response = await overSocket(panel.socketPath!, "POST", "/api/control/operator/set-orchestration-settings",
      { "x-orca-client": "cli:test" }, {
        commandId: `membership-${mode}-${revision}`, expectedRevision: revision,
        payload: { maxRunningGroups, membershipIndex: mode === "on" },
      });
    expect(response.status, response.text).toBe(200);
  };
  const restart = async () => {
    await panel.close();
    untrackSocketPanel(panel);
    panel = await boot(w, fast);
  };
  /** Health once the pump has reached `done`, bounded: a pump that never gets there fails by name rather than hanging. */
  const settled = async (done: (health: { membershipRead: unknown; derived?: unknown }) => boolean) => {
    for (let i = 0; i < 200; i++) {
      const health = await get("health");
      if (done(health)) return health;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw new Error(`membership pump never settled: ${JSON.stringify((await get("health")).membershipRead)}`);
  };
  const indexed = (h: { membershipRead: unknown }) => (h.membershipRead as { readMode: string }).readMode === "indexed";

  expect((await settled(indexed)).membershipRead).toEqual({ configured: "on", readMode: "indexed" });
  await set("off");
  expect((await get("health")).membershipRead).toEqual({ configured: "off", readMode: "legacy" });
  expect((await settled((h) => h.derived === undefined)).membershipRead).toEqual({ configured: "off", readMode: "legacy" });
  await set("on");
  expect((await settled(indexed)).membershipRead).toEqual({ configured: "on", readMode: "indexed" });
  await set("off");
  await restart();
  expect((await get("health")).membershipRead).toEqual({ configured: "off", readMode: "legacy" });
});

it("health remains readable when the configured membership setting is malformed", async () => {
  const w = await workspace();
  const panel = await boot(w);
  const db = new DatabaseSync(join(w.state, "control.sqlite"));
  try {
    db.prepare("INSERT INTO orchestration_settings (singleton,revision,body) VALUES (1,1,?) ON CONFLICT(singleton) DO UPDATE SET body=excluded.body")
      .run(JSON.stringify({ maxRunningGroups: 3, membershipIndex: "yes" }));
  } finally {
    db.close();
  }
  const response = await overSocket(panel.socketPath!, "GET", "/api/control/health");
  expect(response.status, response.text).toBe(200);
  // An unreadable setting is off for reads (membershipIndexSetting: the legacy read is the safe side).
  expect(JSON.parse(response.text).membershipRead).toEqual({ configured: "unknown", readMode: "legacy" });
});
