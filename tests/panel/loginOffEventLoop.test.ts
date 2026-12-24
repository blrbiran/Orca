import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { createPanelAuth } from "../../src/panel/auth.js";
import { loadScaledMs } from "../helpers/loadScale.js";

// #644 R9-10 (master spec §9.14): a login's scrypt at N=2^17 took 0.3-0.4 s on the panel's event loop, and every other
// request and stream waited for it. This file never calls useTestScryptCost (nor imports the auth fixtures, which do),
// so the check runs at the production cost: the loop must stay free while it is in flight.
let tmp: string | undefined;
afterEach(async () => { if (tmp !== undefined) await rm(tmp, { recursive: true, force: true }); tmp = undefined; });

it("a login's password check leaves the event loop free: work queued after it starts runs before it ends", async () => {
  tmp = await mkdtemp(join(tmpdir(), "orca-login-loop-"));
  const auth = createPanelAuth({ root: join(tmp, "control"), by: "tester", sessionDays: 15, log: () => undefined, nowMs: Date.now });
  try {
    const order: string[] = [];
    // An unknown name is checked against the dummy hash: the same scrypt as a real account's.
    const pending = auth.login("nobody", "wrong wrong wrong", Date.now()).then((result) => { order.push("login"); return result; });
    setImmediate(() => order.push("immediate"));
    setTimeout(() => order.push("timer"), 1);
    expect(await pending).toEqual({ ok: false, code: "login-failed" });
    expect(order).toEqual(["immediate", "timer", "login"]);
  } finally { auth.close(); }
}, loadScaledMs(60_000));
