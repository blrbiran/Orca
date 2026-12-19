import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { expect, it } from "vitest";
import { boot, overSocket, untrackSocketPanel, useSocketPanels, workspace } from "./fixtures/socketPanel.js";

useSocketPanels();

it("the configured membership reader takes effect at once, without a restart (tester #671)", async () => {
  const w = await workspace();
  let panel = await boot(w);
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
    panel = await boot(w);
  };

  expect((await get("health")).membershipRead).toEqual({ configured: "on", readMode: "indexed" });
  await set("off");
  expect((await get("health")).membershipRead).toEqual({ configured: "off", readMode: "legacy" });
  await set("on");
  expect((await get("health")).membershipRead).toEqual({ configured: "on", readMode: "indexed" });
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
