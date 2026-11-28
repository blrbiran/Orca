import { describe, expect, it } from "vitest";
import { socketPathBytes, socketSafeTmpBase } from "./socketSafeTmp.js";

// #590 root A: the scoped temp root nests two mkdtemp directories before the control store appends
// `proj-<hash>/control.sock`. macOS's default $TMPDIR is 57 bytes, which put the deepest path at 124 and made every
// panel criterion fail with control-socket-path-too-long. The chooser falls back to /tmp when the outer base cannot
// fit the budget; this criterion pins the arithmetic, not the machine.
const LONG_MACOS_TMPDIR = "/private/var/folders/3q/78bzppn50l3b8xxv5221g34c0000gp/T";

describe("the scoped temp base keeps control.sock bindable (#590 root A)", () => {
  it("keeps a short base and moves a long one under /tmp", () => {
    expect(socketPathBytes("/tmp")).toBeLessThanOrEqual(103);
    expect(socketSafeTmpBase("/tmp")).toBe("/tmp");
    expect(socketPathBytes(LONG_MACOS_TMPDIR)).toBeGreaterThan(103);
    expect(socketSafeTmpBase(LONG_MACOS_TMPDIR)).toBe("/tmp");
    expect(socketPathBytes(socketSafeTmpBase(LONG_MACOS_TMPDIR))).toBeLessThanOrEqual(103);
  });
});
