// @vitest-environment jsdom
/**
 * Integration + panel fixes spec §9.2 item 3: token amounts are typed and shown as grouped integers
 * ("10,000,000", grouped by the app language), parsed from `,` / space / U+00A0 / U+202F separators, refused in the
 * field (and never sent) when they are anything else, and hinted by magnitude ("≈ 10M" / "约 10M"; issue #84: K/M/B in both languages).
 */
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import type { JSX } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AccountContext } from "../src/AuthGate.js";
import type { Me } from "../src/auth.js";
import { BudgetEditor, CONTEXT_POLICY_KEY, groupLimitKey } from "../src/BudgetEditor.js";
import { RequirementsPanel } from "../src/RequirementsPanel.js";
import { TokenInput, formatTokens, parseTokens, shortTokens } from "../src/TokenInput.js";
import i18n from "../src/i18n.js";
import type { ControlAction } from "../src/controlApi.js";
import type { GroupViewV1 } from "../src/controlTypes.js";
import { amount, config as boardConfig, view as boardView, workItem } from "./fixtures/board.js";
import { config, requirementView, summaryWith } from "./fixtures/requirement.js";
import { pickOption } from "./selectControl.js";

const owner: Me = { user: { id: "u1", name: "olga", roles: ["owner"], mustChangePassword: false }, expiresAt: 0, sessionDays: 15 };
afterEach(async () => { cleanup(); await i18n.changeLanguage("en"); });

describe("parseTokens", () => {
  it.each([
    ["10,000,000"], ["10 000 000"], ["10\u00A0000\u00A0000"], ["10\u202F000\u202F000"], ["10000000"], ["  10,000,000  "],
  ])("reads %j as 10000000", (text) => { expect(parseTokens(text)).toBe(10_000_000); });
  it.each([["10.000.000"], ["1e7"], ["-5"], ["abc"], ["1.5"], [""], ["10_000"], ["9007199254740992"]])("refuses %j", (text) => {
    expect(parseTokens(text)).toBeNull();
  });
  it("reads the largest safe integer", () => { expect(parseTokens(String(Number.MAX_SAFE_INTEGER))).toBe(Number.MAX_SAFE_INTEGER); });
});

describe("formatTokens / shortTokens", () => {
  it("groups with a comma in both app languages", () => {
    expect(formatTokens(10_000_000, "en")).toBe("10,000,000");
    expect(formatTokens(10_000_000, "zh")).toBe("10,000,000");
  });
  // Issue #84 (human: 中文界面也统一用 K/M/B): one scale in every language; zh used to write "1000 万" and "1.5 亿".
  it("writes the magnitude in K/M/B whatever the language", () => {
    expect(shortTokens(10_000_000)).toBe("10M");
    expect(shortTokens(1_500)).toBe("1.5K");
    expect(shortTokens(2_300_000_000)).toBe("2.3B");
    expect(shortTokens(1_639_000)).toBe("1.6M");
    expect(shortTokens(150_000_000)).toBe("150M");
    expect(shortTokens(999)).toBe("999");
    expect(shortTokens(-2_500)).toBe("-2.5K");
  });
});

function Harness(props: { start: number | null; min?: number; onChange: (n: number) => void; onInvalid?: () => void }): JSX.Element {
  const [value, setValue] = useState(props.start);
  return <TokenInput aria-label="amount" value={value} min={props.min} onInvalid={props.onInvalid} onChange={(n) => { setValue(n); props.onChange(n); }} />;
}
const box = (): HTMLInputElement => screen.getByRole("textbox", { name: "amount" }) as HTMLInputElement;

describe("TokenInput", () => {
  it("shows the grouped integer, re-formats on blur, and passes the integer on", () => {
    const onChange = vi.fn();
    render(<Harness start={10_000_000} onChange={onChange} />);
    expect(box().value).toBe("10,000,000");
    expect(box().inputMode).toBe("numeric");
    fireEvent.change(box(), { target: { value: "12345" } });
    expect(onChange).toHaveBeenLastCalledWith(12345);
    expect(box().value).toBe("12345");
    fireEvent.blur(box());
    expect(box().value).toBe("12,345");
  });
  it("keeps invalid text, shows the field error and never calls onChange", () => {
    const onChange = vi.fn(), onInvalid = vi.fn();
    render(<Harness start={1000} onChange={onChange} onInvalid={onInvalid} />);
    fireEvent.change(box(), { target: { value: "10.000.000" } });
    expect(onChange).not.toHaveBeenCalled();
    expect(onInvalid).toHaveBeenCalledTimes(1);
    expect(box().value).toBe("10.000.000");
    expect(screen.getByRole("alert").textContent).toContain("Enter a whole number");
    fireEvent.blur(box());
    expect(box().value).toBe("10.000.000");
  });
  it("refuses an amount under min", () => {
    const onChange = vi.fn();
    render(<Harness start={5} min={1} onChange={onChange} />);
    fireEvent.change(box(), { target: { value: "0" } });
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toBeTruthy();
  });
  it("hints the magnitude in the app language and none below a thousand", async () => {
    render(<Harness start={10_000_000} onChange={vi.fn()} />);
    expect(screen.getByText("≈ 10M")).toBeTruthy();
    cleanup();
    await i18n.changeLanguage("zh");
    render(<Harness start={10_000_000} onChange={vi.fn()} />);
    expect(screen.getByText("约 10M")).toBeTruthy();
    cleanup();
    render(<Harness start={999} onChange={vi.fn()} />);
    expect(screen.queryByText(/约/)).toBeNull();
  });
  it("takes a value changed from outside, but not a re-render with the value just typed", () => {
    const { rerender } = render(<TokenInput aria-label="amount" value={1000} onChange={vi.fn()} />);
    fireEvent.change(box(), { target: { value: "2,5" } });
    rerender(<TokenInput aria-label="amount" value={25} onChange={vi.fn()} />);
    expect(box().value).toBe("2,5");
    rerender(<TokenInput aria-label="amount" value={77000} onChange={vi.fn()} />);
    expect(box().value).toBe("77,000");
  });
  it("with allowEmpty a blank field is an answer (onClear), not an error; without it the blank field errors", () => {
    const onClear = vi.fn(), onChange = vi.fn();
    const { rerender } = render(<TokenInput aria-label="amount" value={5} allowEmpty onClear={onClear} onChange={onChange} />);
    fireEvent.change(box(), { target: { value: "" } });
    expect(screen.queryByRole("alert")).toBeNull();
    expect(onClear).toHaveBeenCalledTimes(1);
    expect(onChange).not.toHaveBeenCalled();
    rerender(<TokenInput aria-label="amount" value={5} onChange={onChange} />);
    expect(screen.getByRole("alert")).toBeTruthy();
  });
  it("final review M-T10: with a label, the label holds only its text; the hint and the field error sit beside the field", () => {
    const { container } = render(<TokenInput label="Token limit" value={9_000_000} onChange={vi.fn()} min={1} />);
    expect([...container.querySelectorAll("label")].map((node) => node.textContent)).toEqual(["Token limit"]);
    expect(container.querySelectorAll("label small")).toHaveLength(0);
    expect(screen.getByRole("textbox", { name: "Token limit" })).toBeTruthy();
    expect(container.textContent).toContain("≈ 9M");
    fireEvent.change(screen.getByRole("textbox", { name: "Token limit" }), { target: { value: "0" } });
    expect(screen.getByRole("alert")).toBeTruthy();
    expect(container.querySelectorAll("label [role=alert]")).toHaveLength(0);
  });

  it("shows an empty field without an error when the value is null", () => {
    render(<Harness start={null} onChange={vi.fn()} />);
    expect(box().value).toBe("");
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("RequirementsPanel limits", () => {
  const mount = (onCommand: (a: ControlAction) => void): void => {
    render(<AccountContext.Provider value={owner}><RequirementsPanel config={config} summary={summaryWith(requirementView("answered"))} views={{}} selected={null} agents={null} language="en" onSelect={() => {}} onCommand={onCommand} /></AccountContext.Provider>);
  };
  const form = (): HTMLElement => screen.getByRole("form", { name: "New requirement" });
  const start = (): void => {
    fireEvent.change(within(form()).getByRole("textbox", { name: "Idea" }), { target: { value: "Print a page." } });
  };
  it("shows the default unlimited ceiling and sends a typed grouped amount as an integer", () => {
    const onCommand = vi.fn();
    mount(onCommand);
    const limit = within(form()).getByRole("textbox", { name: "Token limit" }) as HTMLInputElement;
    expect(limit.value).toBe("");
    start();
    fireEvent.change(limit, { target: { value: "12,345" } });
    fireEvent.click(within(form()).getByRole("button", { name: "Start clarifying" }));
    expect((onCommand.mock.calls[0]![0] as ControlAction).payload).toMatchObject({ limit: { tokens: 12345 } });
  });
  it("sends nothing while the limit text is not an amount", () => {
    const onCommand = vi.fn();
    mount(onCommand);
    start();
    fireEvent.change(within(form()).getByRole("textbox", { name: "Token limit" }), { target: { value: "12x" } });
    const submit = within(form()).getByRole("button", { name: "Start clarifying" }) as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
    fireEvent.submit(form());
    expect(onCommand).not.toHaveBeenCalled();
  });
  it("raises a requirement's limit with the typed grouped amount, and not with invalid text", () => {
    const onCommand = vi.fn();
    const base = requirementView("answered");
    const view = { ...base, summary: { ...base.summary, requirement: { ...base.summary.requirement!, waiting: "requirement-budget-exhausted" as const } } };
    const Raise = (): JSX.Element => <AccountContext.Provider value={owner}><RequirementsPanel config={config} summary={summaryWith(view)} views={{ r: view }} selected="r" agents={null} language="en" onSelect={() => {}} onCommand={onCommand} /></AccountContext.Provider>;
    render(<Raise />);
    const raise = screen.getByRole("form", { name: "Raise the limit" });
    const limit = within(raise).getByRole("textbox", { name: "Token limit" });
    fireEvent.change(limit, { target: { value: "20 000 000" } });
    fireEvent.submit(raise);
    expect((onCommand.mock.calls[0]![0] as ControlAction).payload).toMatchObject({ limit: { tokens: 20_000_000 } });
    fireEvent.change(limit, { target: { value: "2e7" } });
    fireEvent.submit(raise);
    expect(onCommand).toHaveBeenCalledTimes(1);
  });
});

describe("a refusal flag never outlives the text it was about (review I1)", () => {
  it("new requirement: the repository switch replaces the limit text and frees the button", async () => {
    // Ruling: human 「这次批准改写所有必要的判据」 (session b999cc81): a repository chosen in the target picker swaps in that repository's limit draft
    const two = { ...config, repositories: [{ repoId: "repo", displayName: "Repo R" }, { repoId: "other", displayName: "Repo O" }] };
    render(<AccountContext.Provider value={owner}><RequirementsPanel config={two} summary={summaryWith(requirementView("answered"))} views={{}} selected={null} agents={null} language="en" onSelect={() => {}} onCommand={vi.fn()} /></AccountContext.Provider>);
    const form = screen.getByRole("form", { name: "New requirement" });
    const limit = (): HTMLInputElement => within(form).getByRole("textbox", { name: "Token limit" }) as HTMLInputElement;
    const start = (): HTMLButtonElement => within(form).getByRole("button", { name: "Start clarifying" }) as HTMLButtonElement;
    fireEvent.change(within(form).getByRole("textbox", { name: "Idea" }), { target: { value: "Print a page." } });
    fireEvent.change(limit(), { target: { value: "5,000,000" } });
    await pickOption(within(form).getByRole("combobox", { name: "Repository" }), "Repo O");
    fireEvent.change(limit(), { target: { value: "12x" } });
    expect(start().disabled).toBe(true);
    await pickOption(within(form).getByRole("combobox", { name: "Repository" }), "Repo R");
    expect(limit().value).toBe("5,000,000");
    expect(within(form).queryByRole("alert")).toBeNull();
    expect(start().disabled).toBe(false);
  });
  it("raise limit: selecting another requirement replaces the text and frees the button", () => {
    const base = requirementView("answered");
    const waiting = { ...base.summary.requirement!, waiting: "requirement-budget-exhausted" as const };
    const one = { ...base, summary: { ...base.summary, requirement: waiting } };
    const two = { ...one, summary: { ...one.summary, groupId: "g2" }, ledger: { ...one.ledger, limit: { ...one.ledger.limit, tokens: 20_000_000 } } };
    const panel = (selected: string): JSX.Element => <AccountContext.Provider value={owner}><RequirementsPanel config={config} summary={summaryWith(one)} views={{ r: one, r2: two }} selected={selected} agents={null} language="en" onSelect={() => {}} onCommand={vi.fn()} /></AccountContext.Provider>;
    const { rerender } = render(panel("r"));
    const raise = (): HTMLElement => screen.getByRole("form", { name: "Raise the limit" });
    fireEvent.change(within(raise()).getByRole("textbox", { name: "Token limit" }), { target: { value: "12x" } });
    expect((within(raise()).getByRole("button", { name: "Raise the limit" }) as HTMLButtonElement).disabled).toBe(true);
    rerender(panel("r2"));
    expect((within(raise()).getByRole("textbox", { name: "Token limit" }) as HTMLInputElement).value).toBe("20,000,000");
    expect(within(raise()).queryByRole("alert")).toBeNull();
    expect((within(raise()).getByRole("button", { name: "Raise the limit" }) as HTMLButtonElement).disabled).toBe(false);
  });
});

describe("BudgetEditor token fields", () => {
  const editable = (): GroupViewV1 => ({
    ...boardView([workItem({ taskId: "a" })]),
    proposal: { ...boardView([]).proposal, state: "editable", profiles: null, budgetMode: null },
    allocations: [{ ownerKind: "task", ownerId: "a", bucket: "work", state: "draft-encumbered", amount: amount(3_000_000),
      fieldProvenance: { tokens: { provenance: "human", estimateId: null }, activeMs: { provenance: "human", estimateId: null }, attempts: { provenance: "human", estimateId: null }, sessions: { provenance: "human", estimateId: null } } }],
  });
  const Editor = (props: { onCommand: (a: ControlAction) => void }): JSX.Element => <EditorWith initial={{}} onCommand={props.onCommand} />;
  function EditorWith(props: { view?: GroupViewV1; initial: Record<string, string>; onCommand: (a: ControlAction) => void }): JSX.Element {
    const [drafts, setDrafts] = useState<Record<string, string>>(props.initial);
    return <AccountContext.Provider value={owner}><BudgetEditor view={props.view ?? editable()} config={boardConfig} selectionsHash={"9".repeat(64)} drafts={drafts} onCommand={props.onCommand}
      onDraft={(key, text) => setDrafts((d) => { const n = { ...d }; if (text === "") delete n[key]; else n[key] = text; return n; })} /></AccountContext.Provider>;
  }
  it("groups the allocation, group limit and handoff fields", () => {
    render(<Editor onCommand={vi.fn()} />);
    expect((screen.getByRole("textbox", { name: /^a work tokens/ }) as HTMLInputElement).value).toBe("3,000,000");
    const limits = within(screen.getByRole("group", { name: "Group limit" })).getAllByRole("textbox") as HTMLInputElement[];
    expect(limits[0]!.value).toBe("9,000,000");
    // Ruling (2026-11-12, tester follow-up F): #195 -- a proposal with no threshold shows a blank field marked "not set";
    // it used to show "0", which read as a threshold of zero.
    expect((screen.getByRole("textbox", { name: /^Hand off at context tokens/ }) as HTMLInputElement).value).toBe("");
  });
  it("saves a typed grouped allocation as an integer and refuses invalid text instead of sending the old value", () => {
    const onCommand = vi.fn();
    render(<Editor onCommand={onCommand} />);
    const field = screen.getByRole("textbox", { name: /^a work tokens/ });
    fireEvent.change(field, { target: { value: "4,000,000" } });
    fireEvent.click(screen.getByRole("button", { name: "Save proposal" }));
    expect(JSON.stringify((onCommand.mock.calls[0]![0] as ControlAction).payload)).toContain("4000000");
    // A valid edit of another field must not carry the refused one along unseen.
    fireEvent.change(screen.getByRole("textbox", { name: /^a work activeMs/ }), { target: { value: "50" } });
    expect((screen.getByRole("button", { name: "Save proposal" }) as HTMLButtonElement).disabled).toBe(false);
    fireEvent.change(field, { target: { value: "4.000.000" } });
    expect((screen.getByRole("button", { name: "Save proposal" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Set limit" }));
    expect(onCommand).toHaveBeenCalledTimes(1);
  });
  it("confirms with the typed grouped handoff amount as an integer, and not while that text is not an amount", () => {
    const onCommand = vi.fn();
    render(<Editor onCommand={onCommand} />);
    const handoff = screen.getByRole("textbox", { name: /^Hand off at context tokens/ });
    fireEvent.change(handoff, { target: { value: "150,000" } });
    fireEvent.click(screen.getByRole("button", { name: "Confirm task plan" }));
    expect((onCommand.mock.calls[0]![0] as ControlAction).payload).toMatchObject({ contextPolicy: { handoffAtContextTokens: 150_000 } });
    fireEvent.change(handoff, { target: { value: "150k" } });
    expect((screen.getByRole("button", { name: "Confirm task plan" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Confirm task plan" }));
    expect(onCommand).toHaveBeenCalledTimes(1);
  });
  it("keeps activeMs, attempts and sessions as plain numeric text", () => {
    render(<Editor onCommand={vi.fn()} />);
    const [, activeMs] = within(screen.getByRole("group", { name: "Group limit" })).getAllByRole("textbox") as HTMLInputElement[];
    expect(activeMs!.value).toBe("90000000");
  });
  it("starts without a refusal flag kept from text that is gone, so Save and Confirm are not held without an error (review I1)", () => {
    const stored = { [CONTEXT_POLICY_KEY("g")]: "invalid", [groupLimitKey("g", "tokens")]: "invalid" };
    render(<AccountContext.Provider value={owner}><EditorWith initial={stored} onCommand={vi.fn()} /></AccountContext.Provider>);
    expect(screen.queryByRole("alert")).toBeNull();
    expect((screen.getByRole("button", { name: "Confirm task plan" }) as HTMLButtonElement).disabled).toBe(false);
    // Ruling (2026-11-12, tester follow-up F): #195 -- a proposal with no threshold shows a blank field marked "not set";
    // it used to show "0", which read as a threshold of zero.
    expect((screen.getByRole("textbox", { name: /^Hand off at context tokens/ }) as HTMLInputElement).value).toBe("");
  });
  it("accepts a blank handoff field as unset: no error, and Confirm sends null (review I2)", () => {
    const onCommand = vi.fn();
    render(<Editor onCommand={onCommand} />);
    const handoff = screen.getByRole("textbox", { name: /^Hand off at context tokens/ });
    fireEvent.change(handoff, { target: { value: "150,000" } });
    fireEvent.change(handoff, { target: { value: "" } });
    expect(screen.queryByRole("alert")).toBeNull();
    expect((screen.getByRole("button", { name: "Confirm task plan" }) as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Confirm task plan" }));
    expect((onCommand.mock.calls[0]![0] as ControlAction).payload).toMatchObject({ contextPolicy: { handoffAtContextTokens: null } });
  });
  // Tester follow-up F §1 (#195, human ruling 「要改」): nothing in production reports context usage, so the threshold does
  // nothing; the editor says so beside the field whatever the profiles declare, and calls the field optional.
  // #644 round eight (person's ruling 2026-12-09 to activate the context protocol; grant 「批准改写所有必要的判据」): the note
  // now says the hand-off acts under a realtime worker profile (was "...is not active: no installed agent reports context usage...").
  it("says beside the handoff field when context hand-off acts and that the field is optional (#195, #644)", () => {
    render(<Editor onCommand={vi.fn()} />);
    expect(screen.getByRole("textbox", { name: "Hand off at context tokens (optional; blank keeps it unset)" })).toBeTruthy();
    expect(screen.getByTestId("context-handoff-inactive").textContent)
      .toBe("Context hand-off acts only under a worker profile that observes context in realtime: at the threshold the run hands off and its task continues from there (at most 3 times in a row). The threshold is optional.");
  });
  // Tester follow-up F §1 (#195): no threshold is a blank field marked "not set"; confirming it untouched sends null, and a
  // typed number still sends that number.
  it("shows no threshold as a blank field marked not set; untouched it confirms null, typed it confirms the number (#195)", () => {
    const onCommand = vi.fn();
    render(<Editor onCommand={onCommand} />);
    const handoff = screen.getByRole("textbox", { name: /^Hand off at context tokens/ }) as HTMLInputElement;
    expect(handoff.value).toBe("");
    expect(handoff.closest(".token-field")!.textContent).toContain("not set");
    fireEvent.click(screen.getByRole("button", { name: "Confirm task plan" }));
    expect((onCommand.mock.calls[0]![0] as ControlAction).payload).toMatchObject({ contextPolicy: { handoffAtContextTokens: null } });
    fireEvent.change(handoff, { target: { value: "200,000" } });
    expect(handoff.closest(".token-field")!.textContent).not.toContain("not set");
    fireEvent.click(screen.getByRole("button", { name: "Confirm task plan" }));
    expect((onCommand.mock.calls[1]![0] as ControlAction).payload).toMatchObject({ contextPolicy: { handoffAtContextTokens: 200_000 } });
  });
  it("final review M-T10: the group limit's magnitude hint sits beside its input, outside the label's text", () => {
    render(<Editor onCommand={vi.fn()} />);
    const fieldset = screen.getByRole("group", { name: "Group limit" });
    const labels = [...fieldset.querySelectorAll("label")];
    expect(labels[0]!.textContent).toBe("tokens");
    expect(fieldset.querySelectorAll("label small")).toHaveLength(0);
    expect([...fieldset.querySelectorAll("small")].map((node) => node.textContent)).toEqual(["≈ 9M"]);
    // The label still names the field, and the hint is not part of that name.
    expect((screen.getByLabelText("tokens", { selector: "input" }) as HTMLInputElement).value).toBe("9,000,000");
  });

  it("sends a typed grouped group limit", () => {
    const onCommand = vi.fn();
    render(<Editor onCommand={onCommand} />);
    const [tokens] = within(screen.getByRole("group", { name: "Group limit" })).getAllByRole("textbox");
    fireEvent.change(tokens!, { target: { value: "9 500 000" } });
    fireEvent.click(screen.getByRole("button", { name: "Set limit" }));
    expect((onCommand.mock.calls[0]![0] as ControlAction).payload).toMatchObject({ limit: { tokens: 9_500_000 } });
  });
});
