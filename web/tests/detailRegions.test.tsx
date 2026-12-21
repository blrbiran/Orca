// @vitest-environment jsdom
/** Task4: region defaults are presentation; eligibility remains with existing controls. */
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { useState, type JSX } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { ControlGroupView } from "../src/ControlGroupView.js";
import { AccountContext } from "../src/AuthGate.js";
import { config, view, workItem, run } from "./fixtures/board.js";
import { pickOption } from "./selectControl.js";
import type { GroupViewV1 } from "../src/controlTypes.js";
afterEach(cleanup);
const mount = (value: GroupViewV1, focus?: import("../src/ControlGroupView.js").ControlGroupViewProps["focus"]) => render(<ControlGroupView view={value} focus={focus} config={config} uncertain={[]} drafts={{}} onDraft={vi.fn()} onCommand={vi.fn()} />);
const select = (name: string) => fireEvent.click(screen.getByRole("tab", { name }));
const selected = () => screen.getByRole("tab", { selected: true }).textContent;
it.each([["draft", "Preparation"], ["running", "Progress"], ["review", "Progress"], ["done", "Results"]] as const)("stored %s defaults to %s", (state, region) => {
 const value = view([]); value.summary.state = state; mount(value);
 expect(selected()).toBe(region);
 if (state === "done") expect(screen.getByRole("tabpanel").textContent).toContain("explanation is missing");
});
it("explicit problem owner overrides default and a poll preserves manual region and focus", () => {
 const value = view([workItem({taskId:"a"})]); const focus = {kind:"group",groupId:"g",region:"problem",taskId:"a",runId:null} as const;
 const app=mount(value,focus); expect(selected()).toBe("Problems"); select("Technical details");
 const tab=screen.getByRole("tab",{name:"Technical details"}); tab.focus();
 app.rerender(<ControlGroupView view={{...value,summary:{...value.summary,state:"done"},changeSeq:5}} focus={focus} config={config} uncertain={[]} drafts={{}} onDraft={vi.fn()} onCommand={vi.fn()} />);
 expect(selected()).toBe("Technical details"); expect(document.activeElement).toBe(tab);
});
/** Ruling: R1 (plan 2026-11-10-tester-followup-b T8, #219): the label being typed lives in the caller's draft store (App's). */
function Held(props: { value: GroupViewV1 }): JSX.Element {
 const [drafts, setDrafts] = useState<Record<string, string>>({});
 return <ControlGroupView view={props.value} config={config} uncertain={[]} drafts={drafts} onDraft={(key, text) => setDrafts((all) => ({ ...all, [key]: text }))} onCommand={vi.fn()} />;
}
it("task form input stays mounted across regions and polls", () => {
 // Ruling: R1 (plan 2026-11-10-tester-followup-b T8, #219) -- mounted with a draft store that keeps what is typed, as App's does.
 const value=view([workItem({taskId:"a"})]); const app=render(<Held value={value} />);
 fireEvent.click(screen.getAllByRole("button",{name:"a"})[0]!);
 const input=screen.getByRole("combobox",{name:"Add label"}) as HTMLInputElement;
 fireEvent.change(input,{target:{value:"keep my unfinished text"}}); select("Preparation"); select("Progress");
 app.rerender(<Held value={{...value,changeSeq:5}} />);
 expect((screen.getByRole("combobox",{name:"Add label"}) as HTMLInputElement).value).toBe("keep my unfinished text");
});
it("active and failed task facts remain visible together without inferring success", () => {
 const failed=run({runId:"failed",taskId:"b",state:"settled-failed",outcome:"failed",stopReason:"Error: codex-event-error"});
 mount(view([workItem({taskId:"a",status:"active"}),workItem({taskId:"b",status:"blocked",currentRunId:"failed",lineageRunIds:["failed"]})],[failed]));
 const panel=screen.getByRole("tabpanel");expect(panel.textContent).toContain("active");expect(panel.textContent).toContain("blocked");expect(within(panel).getByText(/reported an error/)).toBeTruthy();
 select("Problems");expect(screen.getByRole("tabpanel").textContent).toContain("settled-failed");
});
it("every region of an archived group remains read-only with unarchive available", () => {
 const value=view([workItem({taskId:"a",labels:["bug"]})]);value.summary.archived=true; mount(value);
 // Ruling: plan 2026-11-10-tester-followup-b T7 (#228/#226): the Live region is among the tabs. Human, 2026-11-10: "Allow all three (Recommended)".
 for(const name of ["Progress","Live","Preparation","Problems","Results","Runs and evidence","Technical details"]){
  select(name); expect(screen.queryAllByRole("button",{name:/^(Start|Pause new tasks|Save progress and stop|Resume|Continue|Retry|Set limit|Save|Confirm|Archive group)/})).toHaveLength(0);
  expect(screen.queryAllByRole("textbox").filter(x=>!(x as HTMLInputElement).readOnly)).toHaveLength(0);
 }
 expect(screen.getByRole("button",{name:"Unarchive"})).toBeTruthy();
});
it("an editable system draft has no manual confirmation controls", () => {
 const value = view([]);
 value.summary.state = "draft";
 value.proposal.state = "editable";
 const app = mount(value);
 expect(screen.queryAllByRole("button", { name: /^Confirm/ })).toHaveLength(2);
 app.rerender(<ControlGroupView view={{ ...value, summary: { ...value.summary,
   systemDebug: { source: { kind: "criteria-review", groupId: "source", taskId: "a", runId: "r" }, stackOn: null, settled: null },
 } }} config={config} uncertain={[]} drafts={{}} onDraft={vi.fn()} onCommand={vi.fn()} />);
 expect(screen.queryAllByRole("button", { name: /^Confirm/ })).toHaveLength(0);
});
it("a refused model review shows its recorded reason in the group", () => {
 const value = view([]);
 value.summary.state = "done";
 value.summary.storedState = "draft";
 value.summary.systemDebug = { source: { kind: "model-review", repoId: "orca", target: "main", from: "1".repeat(40), to: "2".repeat(40), runSeq: 1 },
   stackOn: null, settled: { state: "errored", at: 1, detail: "confirm-refused:task:debug:agent-installation-missing" } };
 mount(value);
 expect(screen.getByText("confirm-refused:task:debug:agent-installation-missing")).toBeTruthy();
 expect(screen.queryByRole("button", { name: "Close group" })).toBeNull();
 expect(screen.getByRole("button", { name: "Archive group" })).toBeTruthy();
});
it("member preparation preserves the owner-only limit restriction", () => {
 render(<AccountContext.Provider value={{user:{id:"m",name:"Member",roles:["member"],mustChangePassword:false},expiresAt:0,sessionDays:1}}><ControlGroupView view={view([])} config={config} uncertain={[]} drafts={{}} onDraft={vi.fn()} onCommand={vi.fn()} /></AccountContext.Provider>);
 select("Preparation"); expect(screen.queryByRole("button",{name:"Set limit"})).toBeNull();expect(screen.getByText("Only an owner can change the group limit.")).toBeTruthy();
});

it("repeated explicit navigation reopens the requested region and task after manual changes", () => {
 const value=view([workItem({taskId:"a"})]);const focus={kind:"group",groupId:"g",region:"problem",taskId:"a",runId:null} as const;
 const props={view:value,focus,config,uncertain:[],drafts:{},onDraft:vi.fn(),onCommand:vi.fn()};
 const app=render(<ControlGroupView {...props} focusRequest={1}/>);select("Progress");fireEvent.click(screen.getAllByRole("button",{name:"a"})[0]!);
 app.rerender(<ControlGroupView {...props} focusRequest={2}/>);
 // Ruling (2026-11-13, tester follow-up J): 「这次批准改写所有必要的判据」 -- #293: the task detail is rendered only in Progress and Results,
 // so Problems shows none; the task stays open and Progress shows it.
 expect(selected()).toBe("Problems");expect(screen.queryByRole("region",{name:"Task a"})).toBeNull();
 select("Progress");expect(screen.getByRole("region",{name:"Task a"})).toBeTruthy();
});
it("problem run navigation opens and focuses the exact existing run controls without sending commands", () => {
 const failed=run({runId:"failed",taskId:"b",state:"blocked",outcome:"failed"});const onCommand=vi.fn();
 render(<ControlGroupView view={view([workItem({taskId:"b",status:"blocked",currentRunId:"failed",lineageRunIds:["failed"]})],[failed])} focus={{kind:"group",groupId:"g",region:"problem",taskId:null,runId:"failed"}} config={config} uncertain={[]} drafts={{}} onDraft={vi.fn()} onCommand={onCommand}/>);
 fireEvent.click(screen.getByRole("button",{name:"Open run controls and evidence · failed"}));
 expect(selected()).toBe("Runs and evidence");expect(document.activeElement?.getAttribute("data-run-id")).toBe("failed");expect(screen.getByRole("button",{name:"Retry task b"})).toBeTruthy();expect(onCommand).not.toHaveBeenCalled();
});
it("integration alias shows retained Git controls inside Results", () => {
 mount(view([]),{kind:"group",groupId:"g",region:"integration",taskId:null,runId:null});
 expect(selected()).toBe("Results");expect(screen.getByRole("region",{name:"Git"})).toBeTruthy();expect(screen.getByRole("region",{name:"Integration of this group"})).toBeTruthy();
});
it("hidden panels are inaccessible while technical evidence remains navigable", () => {
 mount(view([workItem({taskId:"a"})],[run({runId:"evidence-run",evidenceIds:["raw-evidence"]})]));
 expect(screen.queryByRole("region",{name:"Budget proposal"})).toBeNull();
 for(const panel of document.querySelectorAll('[role="tabpanel"]'))expect((panel as HTMLElement).hidden).toBe(panel.getAttribute("data-overview-region")!=="progress");
 // Ruling: raw IDs are available only in the expanded run's full-width detail.
 select("Runs and evidence");fireEvent.click(screen.getByRole("button",{name:"Open run a"}));expect(screen.getByRole("tabpanel").textContent).toContain("raw-evidence");
});

it("Results before completion honestly says not produced and keeps evidence reachable", () => {
 mount(view([]));select("Results");expect(screen.getByRole("status").textContent).toContain("has not been produced");
});
it("a focus belonging to another owner does not override this group's stored default or task", () => {
 mount(view([workItem({taskId:"a"})]),{kind:"group",groupId:"other",region:"results",taskId:"a",runId:null});
 expect(selected()).toBe("Progress");expect(screen.queryByRole("region",{name:"Task a"})).toBeNull();
});
it("all real failure, driver block, unsettled-usage and requested run facts have exact navigation", () => {
 const failed=run({runId:"f",outcome:"failed",state:"settled-recoverable"});const blocked=run({runId:"b",state:"blocked",blockedReason:"driver-block"});const unknown=run({runId:"u",unknownUsageSettlement:{generation:1,highWater:1,remaining:{work:run({}).remaining,handoff:{...run({}).remaining,tokens:run({}).remaining.tokens!}},allowed:false,refusalReason:"proof-required",acknowledge:"charge-remaining-grant"}});const requested=run({runId:"r"});const ordinary=run({runId:"o"});
 mount(view([], [failed,blocked,unknown,requested,ordinary]),{kind:"group",groupId:"g",region:"problem",taskId:null,runId:"r"});
 for(const id of ["f","b","u","r"])expect(screen.getByRole("button",{name:"Open run controls and evidence · "+id})).toBeTruthy();
 expect(screen.queryByRole("button",{name:"Open run controls and evidence · o"})).toBeNull();
});
it("ControlPanel forwards an explicit repeated owner request independently of polls", async () => {
 const {ControlPanel}=await import("../src/ControlPanel.js");const value=view([]);const focus={kind:"group",groupId:"g",region:"problem",taskId:null,runId:null} as const;
 const props={focus,view:value,config,summary:{schema:"orca-control-summary-v1" as const,epoch:"epoch-a",changeSeq:4,resetRequired:false,dispatchBlocked:false,groups:[value.summary]},recovery:{schema:"orca-control-recovery-v1" as const,epoch:"epoch-a",dispatchBlocked:false,blockers:[]},groups:{g:value},selected:"g",drafts:{},uncertain:[],refusal:null,refetchRequired:false,onSelect:vi.fn(),onDraft:vi.fn(),onCommand:vi.fn()};
 const app=render(<ControlPanel {...props} focusRequest={1}/>);select("Results");app.rerender(<ControlPanel {...props} focusRequest={2}/>);expect(selected()).toBe("Problems");
});

it("unsaved integration form stays mounted through region changes", async () => {
 // Ruling: human 「这次批准改写所有必要的判据」 (session b999cc81): the delivery picked in the form survives region changes with the typed target
 mount(view([]));select("Results");const region=screen.getByRole("region",{name:"Integration of this group"});
 await pickOption(within(region).getByRole("combobox",{name:"Delivery"}),"merge into a local branch");
 fireEvent.change(within(region).getByRole("textbox",{name:"Target branch"}),{target:{value:"my unfinished target"}});
 select("Progress");select("Results");expect((within(screen.getByRole("region",{name:"Integration of this group"})).getByRole("textbox",{name:"Target branch"}) as HTMLInputElement).value).toBe("my unfinished target");
});
it("completed Results with missing explanation opens its exact existing evidence run", () => {
 const value=view([],[run({runId:"result-run",state:"settled-recoverable"})]);value.summary.state="done";mount(value);
 expect(screen.getByRole("status").textContent).toContain("explanation is missing");
 // Ruling: human approved necessary criteria changes this round (session 4389b15f, 2026-11-18: 「这一轮必要的判据都允许改。」)
 // #319 proposal 5: one "Open runs and evidence" button (the newest run) replaces the per-run list.
 fireEvent.click(screen.getByRole("button",{name:"Open runs and evidence"}));expect(selected()).toBe("Runs and evidence");expect(document.activeElement?.getAttribute("data-run-id")).toBe("result-run");
 expect(screen.getByRole("button",{name:"evidence"})).toBeTruthy();
});
// Tester #53: a group opened from the Board or a list card sits below the card grid; it scrolls its own heading into view
// once when it opens (not on each poll), and leaves the scrolling to the focus path when an Overview focus targets it.
it("an opened group scrolls itself into view once, unless a focus on it does the scrolling", () => {
 const scrolled: Element[] = [];
 const original = Element.prototype.scrollIntoView;
 Element.prototype.scrollIntoView = function (this: Element) { scrolled.push(this); };
 try {
  const value = view([workItem({ taskId: "a" })]);
  const app = mount(value);
  const section = screen.getByRole("region", { name: "Control group g" });
  expect(scrolled).toEqual([section]);
  app.rerender(<ControlGroupView view={{ ...value, changeSeq: 5 }} config={config} uncertain={[]} drafts={{}} onDraft={vi.fn()} onCommand={vi.fn()} />);
  expect(scrolled).toEqual([section]);
  cleanup(); scrolled.length = 0;
  mount(value, { kind: "group", groupId: "g", region: "problem", taskId: null, runId: null });
  expect(scrolled.filter((element) => element.matches("section[aria-label=\x27Control group g\x27]"))).toEqual([]);
 } finally { Element.prototype.scrollIntoView = original; }
});
// Tester #21: an open task's detail had nothing setting it apart from the table and graph around it. It carries
// .task-detail and the lift's utility string (ui/classes.ts taskDetail), which wins over the generic nested-section rules.
// Ruling: session e236bbe4 blanket authorization -- this now encodes the lift (card colour, firm edge, pop shadow) that
// replaced the 3px accent side stripe impeccable's detector bans; the separation #21 asked for is what stays pinned.
// Ruling: human 「这次批准改写所有必要的判据」 (tester round 2026-10-28, controller session a9f9d6de; Tailwind batch 3): the lift is read off the class string, not the deleted .section-pane section.task-detail rule.
// mutation: drop shadow-float, then bg-elevated, then border-line-strong from taskDetail; or TaskDetail stops wearing it -> red
it("an open task's detail is lifted as a card by its own utility classes", () => {
 mount(view([workItem({ taskId: "a" })]));
 fireEvent.click(screen.getAllByRole("button", { name: "a" })[0]!);
 const region = screen.getByRole("region", { name: "Task a" });
 expect(region.classList.contains("task-detail")).toBe(true);
 for (const lift of ["bg-elevated", "border-line-strong", "shadow-float"]) expect(region.classList.contains(lift), lift).toBe(true);
 expect(region.className).not.toMatch(/border-l-/);
});
