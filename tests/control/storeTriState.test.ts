// #592 criterion 1 (spec §4.2): opening the control store must not depend on being able to run `ps`. On a machine where
// `ps` is refused (EPERM in a sandbox, ENOENT with a stripped PATH) the store threw before this change; a panel that
// cannot read its own start time still has to start, and must record that its identity is weaker so a later reader can
// see it rather than guess.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { openControlStore } from "../../src/control/store.js";

const stateDir = () => mkdtempSync(join(tmpdir(), "orca-store-592-"));

describe("openControlStore under an unreadable ps (#592)", () => {
  it("opens where ps is refused, and records startTimeUnreadable", async () => {
    const dir = stateDir();
    const store = await openControlStore({
      stateDir: dir,
      startTimeOf: async () => ({ kind: "unavailable", errno: "EPERM", detail: "ps: Operation not permitted" })
    });
    const owner = JSON.parse(readFileSync(join(dir, "service-lock", "owner.json"), "utf8"));
    expect(owner.started).toBeNull();
    expect(owner.startTimeUnreadable).toBe("EPERM");
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("a readable ps records the start time and no unreadable marker (bytes unchanged)", async () => {
    const dir = stateDir();
    const store = await openControlStore({ stateDir: dir, startTimeOf: async () => ({ kind: "known", value: "Mon Dec  1 08:00:00 2026" }) });
    const owner = JSON.parse(readFileSync(join(dir, "service-lock", "owner.json"), "utf8"));
    expect(owner.started).toBe("Mon Dec  1 08:00:00 2026");
    expect(owner).not.toHaveProperty("startTimeUnreadable");
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
});