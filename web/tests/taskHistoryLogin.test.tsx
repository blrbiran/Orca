// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useContext } from "react";
import { expect, it, vi } from "vitest";
import * as auth from "../src/AuthGate.js";
import { noteAnswer } from "../src/api.js";

it("retires a login before the child unmounts and never reuses its identity for the same viewer", async () => {
  const me = { user: { id: "viewer", name: "amy", roles: ["member"], mustChangePassword: false },
    expiresAt: Date.now() + 14 * 86_400_000, sessionDays: 15 };
  vi.stubGlobal("fetch", async (path: string) => path === "/api/auth/me" || path === "/api/auth/login"
    ? Response.json(me) : Response.json({}));
  let active: (() => boolean) | null = null;
  function Child() {
    active = useContext(auth.AccountLifetimeContext);
    return <p>history mounted</p>;
  }
  try {
    render(<auth.AuthGate><Child /></auth.AuthGate>);
    await screen.findByText("history mounted");
    const first = active as (() => boolean) | null;
    expect(first?.()).toBe(true);
    act(() => {
      noteAnswer(401, { error: { code: "login-required" } });
      expect(first?.()).toBe(false);
    });
    await screen.findByRole("form", { name: /log in/i });
    fireEvent.change(screen.getByLabelText(/name/i), { target: { value: "amy" } });
    fireEvent.change(screen.getByLabelText(/^password/i), { target: { value: "password" } });
    fireEvent.click(screen.getByRole("button", { name: /log in/i }));
    await screen.findByText("history mounted");
    expect(first?.()).toBe(false);
    expect((active as (() => boolean) | null)?.()).toBe(true);
  } finally {
    cleanup();
    vi.unstubAllGlobals();
  }
});


it("an initial anonymous read is a normal login, not an expired session", async () => {
  vi.stubGlobal("fetch", async () => Response.json({ error: { code: "login-required" } }, { status: 401 }));
  try {
    render(<auth.AuthGate><p>private</p></auth.AuthGate>);
    await screen.findByRole("form", { name: /log in/i });
    expect(screen.queryByText(/session (has )?ended/i)).toBeNull();
  } finally { cleanup(); vi.unstubAllGlobals(); }
});
