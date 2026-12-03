// @vitest-environment jsdom
/**
 * Board spec 2026-10-03 B1, D1, D2: where each task sits (longest dependency path, ties by id), what is not drawn and is
 * counted instead (a missing task, an edge closing a cycle), and the drawn graph as buttons that open the task detail.
 */
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ControlGroupView } from "../src/ControlGroupView.js";
import { GroupGraph } from "../src/GroupGraph.js";
import { layoutDependencies } from "../src/dependencyLayout.js";
import { edgePath, graphGeometry, nodeLines, runNumber, sampleEdge, type Point } from "../src/DependencyGraph.js";
import { config, run, view, workItem } from "./fixtures/board.js";

afterEach(cleanup);

const deps = (taskId: string, ...dependencyTaskIds: string[]) => ({ taskId, dependencyTaskIds });

describe("layoutDependencies (spec D1)", () => {
  it("puts a task one layer after its deepest dependency and orders a layer by task id", () => {
    const layout = layoutDependencies([deps("c", "a", "b"), deps("b", "a"), deps("a"), deps("d")]);
    expect(layout.nodes).toEqual([
      { taskId: "a", layer: 0, index: 0 }, { taskId: "b", layer: 1, index: 0 }, { taskId: "c", layer: 2, index: 0 }, { taskId: "d", layer: 0, index: 1 },
    ]);
    // Ruling (2026-11-12, tester follow-up G): 「这次批准改写所有必要的判据」 — #271: a->c is implied by a->b->c, so it is not
    // drawn but counted; the drawn edges are the reduction (this pinned all three).
    expect(layout.edges).toEqual([{ from: "a", to: "b" }, { from: "b", to: "c" }]);
    expect(layout.implied).toBe(1);
    expect(layout.layers).toBe(3);
    expect([layout.missing, layout.cycleEdges]).toEqual([0, 0]);
  });

  it("counts a dependency on a task the view does not carry instead of drawing or dropping it silently", () => {
    const layout = layoutDependencies([deps("a", "gone"), deps("b", "a")]);
    expect(layout.missing).toBe(1);
    expect(layout.edges).toEqual([{ from: "a", to: "b" }]);
    expect(layout.nodes.map((node) => node.layer)).toEqual([0, 1]);
  });

  it("ends on a cycle, drops the edge that closes it and counts it", () => {
    const layout = layoutDependencies([deps("a", "b"), deps("b", "a")]);
    expect(layout.cycleEdges).toBe(1);
    expect(layout.edges).toHaveLength(1);
    expect(layout.nodes).toHaveLength(2);
  });
});

// #232 residual: inside a layer tasks were ordered by id alone, so two edges between the same pair of layers could cross
// although swapping two tasks would uncross them. A downward barycenter pass (mean row of a task's dependencies, ties by
// id) orders every layer after the first.
describe("ordering a layer to cross fewer edges (#232)", () => {
  /** Pairs of edges between the same two layers that cross, by the rows the layout gives their ends. */
  const crossings = (layout: ReturnType<typeof layoutDependencies>): string[] => {
    const at = new Map(layout.nodes.map((node) => [node.taskId, node]));
    const adjacent = layout.edges.filter((edge) => at.get(edge.to)!.layer === at.get(edge.from)!.layer + 1);
    const found: string[] = [];
    adjacent.forEach((left, i) => adjacent.slice(i + 1).forEach((right) => {
      if (at.get(left.from)!.layer !== at.get(right.from)!.layer) return;
      const order = (at.get(left.from)!.index - at.get(right.from)!.index) * (at.get(left.to)!.index - at.get(right.to)!.index);
      if (order < 0) found.push(`${left.from}->${left.to} x ${right.from}->${right.to}`);
    }));
    return found;
  };
  const rows = (layout: ReturnType<typeof layoutDependencies>, layer: number): string[] =>
    layout.nodes.filter((node) => node.layer === layer).sort((left, right) => left.index - right.index).map((node) => node.taskId);

  // mutation: the barycenter sort is dropped (id order only) -> x above y, one crossing -> red
  it("puts a task beside the row of what it depends on, so id order does not cross the two edges", () => {
    const layout = layoutDependencies([deps("a"), deps("b"), deps("x", "b"), deps("y", "a")]);
    expect(rows(layout, 1)).toEqual(["y", "x"]);
    expect(crossings(layout)).toEqual([]);
  });

  it("orders each later layer from the one before it, through three layers", () => {
    const layout = layoutDependencies([deps("a"), deps("b"), deps("c"), deps("x", "c"), deps("y", "b"), deps("z", "a"), deps("m", "x"), deps("n", "z")]);
    expect([rows(layout, 1), rows(layout, 2)]).toEqual([["z", "y", "x"], ["n", "m"]]);
    expect(crossings(layout)).toEqual([]);
  });

  // mutation: ties broken by reverse id -> q above p -> red
  it("breaks a tie by task id, whatever order the view sent the tasks in", () => {
    const items = [deps("a"), deps("q", "a"), deps("p", "a"), deps("b"), deps("r", "b")];
    const layout = layoutDependencies(items);
    expect(rows(layout, 1)).toEqual(["p", "q", "r"]);
    expect(layoutDependencies([...items].reverse())).toEqual(layout);
  });

  // #606: one downward pass cannot see the layers after a layer, and its ties fall to id order. On this 5x3 mesh (each
  // task depends on two of the three before it; omitted per layer: [0,0,1], [0,0,2], [2,1,1], [1,0,0]) the downward pass
  // alone crossed 12 pairs of adjacent-layer edges (measured on 916a29ab's layout); the upward and downward sweeps with
  // neighbour swaps cross 4, without moving any task to another layer.
  it("crosses fewer edges on a mesh with up and down sweeps and neighbour swaps, every task in the same layer (#606)", () => {
    const omitted = [[0, 0, 1], [0, 0, 2], [2, 1, 1], [1, 0, 0]];
    const items = [0, 1, 2, 3, 4].flatMap((layer) => [0, 1, 2].map((i) => deps(`t${layer}${i}`,
      ...(layer === 0 ? [] : [0, 1, 2].filter((j) => j !== omitted[layer - 1]![i]).map((j) => `t${layer - 1}${j}`)))));
    const layout = layoutDependencies(items);
    // mutation: drop the sweeps and swaps (the downward pass alone) -> 12 crossings, red
    expect(crossings(layout)).toHaveLength(4);
    // The layers are unchanged: each task stays in the layer its longest dependency path gives it.
    expect(layout.nodes.map((node) => [node.taskId, node.layer])).toEqual(items.map((item) => [item.taskId, Number(item.taskId[1])]));
    expect([0, 1, 2, 3, 4].map((layer) => rows(layout, layer).length)).toEqual([3, 3, 3, 3, 3]);
    // Deterministic: the same layout whatever order the view sends the tasks in.
    expect(layoutDependencies([...items].reverse())).toEqual(layout);
  });

  // #606: a denser mesh (found by a seeded search) on which each part is needed: the full layout crosses 6 pairs; the
  // downward pass alone 15, without the upward sweep 12, without the neighbour swaps 8, and keeping the last round rather
  // than the one with the fewest crossings 8 (each measured with only that part removed from this layout, 2026-12-03).
  it("needs each part: the upward sweep, the neighbour swaps and keeping the fewest-crossings round (#606)", () => {
    const spec = [[[], [], [], []], [[1, 2], [0, 1, 2], [0, 3], [0, 1]], [[], [0, 1, 2, 3], [0, 2, 3], [0]], [[3], [0], [2], [3]], [[], [0, 2, 3], [1, 2], []]];
    const items = spec.flatMap((tasks, layer) => tasks.map((dependsOn, i) => deps(`t${layer}${i}`, ...dependsOn.map((j) => `t${layer - 1}${j}`))));
    const layout = layoutDependencies(items);
    // mutation: drop the upward sweep -> 12; the neighbour swaps -> 8; keep the last round -> 8; all -> 15: red
    expect(crossings(layout)).toHaveLength(6);
    expect(layoutDependencies([...items].reverse())).toEqual(layout);
  });
});

describe("the drawn graph (spec B1, D2)", () => {
  const render2 = (items: Parameters<typeof view>[0]) =>
    render(<ControlGroupView view={view(items)} config={config} uncertain={[]} drafts={{}} onDraft={vi.fn()} onCommand={vi.fn()} />);

  it("draws one button per task with its status, and an arrow per dependency", () => {
    render2([workItem({ taskId: "a", status: "completed", category: "done" }), workItem({ taskId: "b", status: "blocked", category: "blocked", dependencyTaskIds: ["a"] })]);
    const graph = screen.getByRole("figure", { name: "Dependency graph" });
    expect(screen.getByRole("button", { name: "a · completed" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "b · blocked" })).toBeTruthy();
    expect([...graph.querySelectorAll("path[data-edge]")].map((edge) => edge.getAttribute("data-edge"))).toEqual(["a->b"]);
    expect(screen.getByRole("button", { name: "b · blocked" }).getAttribute("class")).toBe("dep-node dep-blocked");
  });

  it("opens the task detail from a node, by click and by Enter, and closes it again", () => {
    render2([workItem({ taskId: "a" }), workItem({ taskId: "b", dependencyTaskIds: ["a"] })]);
    fireEvent.click(screen.getByRole("button", { name: "b · active" }));
    expect(screen.getByRole("region", { name: "Task b" })).toBeTruthy();
    fireEvent.keyDown(screen.getByRole("button", { name: "a · active" }), { key: "Enter" });
    expect(screen.getByRole("region", { name: "Task a" })).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Task b" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "a · active" }));
    expect(screen.queryByRole("region", { name: "Task a" })).toBeNull();
  });

  it("draws every task whatever the label filter, since the filter only narrows the table", () => {
    render2([workItem({ taskId: "a", labels: ["bug"] }), workItem({ taskId: "b", labels: ["perf"], dependencyTaskIds: ["a"] })]);
    fireEvent.click(screen.getByRole("checkbox", { name: "perf" }));
    expect(screen.getByRole("button", { name: "a · active" })).toBeTruthy();
  });

  it("says how many dependencies it did not draw", () => {
    render2([workItem({ taskId: "a", dependencyTaskIds: ["gone"] })]);
    expect(within(screen.getByRole("figure", { name: "Dependency graph" })).getByRole("note").textContent).toBe("1 dependency names a task this group does not have; it is not drawn");
  });

  it("draws every task even when no task depends on another (issue-fixes spec §6.5)", () => {
    render2([workItem({ taskId: "a" }), workItem({ taskId: "b" })]);
    const graph = screen.getByRole("figure", { name: "Dependency graph" });
    expect(within(graph).getAllByRole("button").map((node) => node.getAttribute("aria-label"))).toEqual(["a · active", "b · active"]);
    expect(graph.querySelectorAll("path[data-edge]")).toHaveLength(0);
  });
});

describe("category fill, legend and live node text (issue-fixes spec §6.5)", () => {
  const NOW = Date.UTC(2026, 9, 8, 12, 0, 0);
  const minutes = (n: number) => NOW - n * 60_000;
  const progress = { runId: "run-a", step: "execute" as const, attempt: { current: 2, max: 3 }, tokens: null, lastTransitionAt: null };
  const runningItem = workItem({ taskId: "a", category: "running", currentRunId: "run-a", lineageRunIds: ["run-0", "run-a"], progress });
  const runs = (lastActivityAt: number) => [run({ runId: "run-0", state: "settled-restartable" }), run({ runId: "run-a", startedAt: minutes(12), lastActivityAt })];

  it("classes each node by the server's category and draws a legend of all five", () => {
    render(<ControlGroupView view={view([workItem({ taskId: "i", category: "idle" }), workItem({ taskId: "w", category: "waiting" }), workItem({ taskId: "r", category: "running" }),
      workItem({ taskId: "b", category: "blocked" }), workItem({ taskId: "d", category: "done" })])} config={config} uncertain={[]} drafts={{}} onDraft={vi.fn()} onCommand={vi.fn()} now={NOW} />);
    for (const [taskId, category] of [["i", "idle"], ["w", "waiting"], ["r", "running"], ["b", "blocked"], ["d", "done"]] as const) {
      // Tester #117: the word follows the colour; a blocked category no longer reads "active".
      expect(screen.getByRole("button", { name: `${taskId} · ${category === "blocked" ? "blocked" : "active"}` }).getAttribute("class")).toBe(`dep-node dep-${category}`);
    }
    expect(within(screen.getByRole("list", { name: "Legend" })).getAllByRole("listitem").map((entry) => entry.textContent)).toEqual(["idle", "running", "waiting", "blocked", "done"]);
  });

  it("draws each legend swatch with its node's edge, so the legend matches the nodes (#318)", () => {
    render(<ControlGroupView view={view([workItem({ taskId: "i", category: "idle" })])} config={config} uncertain={[]} drafts={{}} onDraft={vi.fn()} onCommand={vi.fn()} now={NOW} />);
    const swatches = [...within(screen.getByRole("list", { name: "Legend" })).getAllByRole("listitem")].map((entry) => entry.querySelector(".dep-swatch")!.getAttribute("class")!.split(" "));
    // The node strokes in styles.css: idle border-strong, running info, waiting warn dashed, blocked danger, done ok.
    // mutation: swap the running and done edges in depSwatchOf -> red; drop border-dashed from waiting -> red
    const edges = swatches.map((classes) => classes.filter((c) => c.startsWith("border-") && c !== "border-0"));
    expect(edges).toEqual([["border-line-strong"], ["border-info"], ["border-warn", "border-dashed"], ["border-danger"], ["border-ok"]]);
  });

  it("shows a running task's step and attempt, its run number past 1 and the time since its run started", () => {
    expect(nodeLines(runningItem, runs(minutes(2)), NOW)).toEqual({ progress: "execute · attempt 2", run: "run 2 · 12 min", stalled: null });
    expect(runNumber(runningItem, [run({ runId: "run-0", state: "failed-before-provider" }), run({ runId: "run-a" })])).toBe(1);
    expect(nodeLines(workItem({ taskId: "z", category: "idle" }), runs(minutes(2)), NOW)).toEqual({ progress: null, run: null, stalled: null });
  });

  it("says 'no progress for N min' only once the current run has been quiet for more than 10 minutes", () => {
    expect(nodeLines(runningItem, runs(minutes(10)), NOW).stalled).toBeNull();
    expect(nodeLines(runningItem, runs(minutes(11)), NOW).stalled).toBe("no progress for 11 min");
    render(<ControlGroupView view={view([runningItem], runs(minutes(11)))} config={config} uncertain={[]} drafts={{}} onDraft={vi.fn()} onCommand={vi.fn()} now={NOW} />);
    const node = screen.getByRole("button", { name: "a · active" });
    expect(node.querySelector("text.dep-stall")?.textContent).toBe("no progress for 11 min");
  });

  it("opens the task detail from a node, the same task the table opens", () => {
    render(<ControlGroupView view={view([runningItem], runs(minutes(2)))} config={config} uncertain={[]} drafts={{}} onDraft={vi.fn()} onCommand={vi.fn()} now={NOW} />);
    fireEvent.click(screen.getByRole("button", { name: "a · active" }));
    expect(screen.getByRole("region", { name: "Task a" })).toBeTruthy();
  });
});

// #232 (plan 2026-11-10-tester-followup-b T7): an edge that skips a layer was one curve straight across it, so it ran
// through the tasks drawn there and read as a dependency on them. Each edge is sampled from the geometry the graph draws.
describe("edge routing (#232)", () => {
  // Ruling (2026-11-12, tester follow-up G): 「这次批准改写所有必要的判据」 — #271 no longer draws an implied edge, and every
  // layer-skipping edge of the old fixtures was implied (T1->T6, a->c), so they drew none and this criterion went vacuous.
  // Each fixture gains a root whose edge skips layers without being implied (T0->T6, x->c); the first case checks it is drawn.
  const sixTasks = [deps("T0"), deps("T1"), deps("T2", "T1"), deps("T3", "T1"), deps("T4", "T1"), deps("T5", "T2", "T3", "T4"), deps("T6", "T0", "T1", "T2", "T3", "T4", "T5")];
  const throughB = [deps("c", "x", "a", "b"), deps("b", "a"), deps("a"), deps("x"), deps("d")];

  it.each([["T0..T6", sixTasks], ["x->c past b", throughB]] as const)("%s: no edge passes through a task it does not join, and every edge is inside the drawing", (_name, items) => {
    const geometry = graphGeometry(layoutDependencies(items));
    // At least one drawn edge runs along a lane (skips a layer), or this criterion has nothing to judge.
    expect(geometry.edges.some((edge) => edge.segments.some((segment) => segment.kind === "line"))).toBe(true);
    const crossings = new Set<string>();
    const outside = new Set<string>();
    for (const edge of geometry.edges) {
      for (const point of sampleEdge(edge.segments)) {
        for (const node of geometry.nodes) {
          if (node.taskId === edge.from || node.taskId === edge.to) continue;
          if (point.x > node.x && point.x < node.x + node.w && point.y > node.y && point.y < node.y + node.h) crossings.add(`${edge.from}->${edge.to} through ${node.taskId}`);
        }
        if (point.x < 0 || point.x > geometry.width || point.y < 0 || point.y > geometry.height) outside.add(`${edge.from}->${edge.to}`);
      }
    }
    expect([...crossings]).toEqual([]);
    expect([...outside]).toEqual([]);
  });

  it("draws each edge and the drawing's size from that same geometry", () => {
    const items = sixTasks.map((task) => workItem({ taskId: task.taskId, dependencyTaskIds: [...task.dependencyTaskIds] }));
    render(<ControlGroupView view={view(items)} config={config} uncertain={[]} drafts={{}} onDraft={vi.fn()} onCommand={vi.fn()} />);
    const geometry = graphGeometry(layoutDependencies(items));
    const graph = screen.getByRole("figure", { name: "Dependency graph" });
    const drawn = Object.fromEntries([...graph.querySelectorAll("path[data-edge]")].map((path) => [path.getAttribute("data-edge"), path.getAttribute("d")]));
    expect(drawn).toEqual(Object.fromEntries(geometry.edges.map((edge) => [`${edge.from}->${edge.to}`, edgePath(edge.segments)])));
    expect(graph.querySelector("svg")!.getAttribute("height")).toBe(String(geometry.height));
  });
});

// #271: the graph drew every declared edge, so A->C beside A->B->C doubled what the drawing says. The drawing is the
// transitive reduction: an edge whose source already reaches its target through another drawn path is not drawn, and the
// page says how many such implied dependencies it hid. The data is untouched, and the board's group graph, whose edges
// are each removable, keeps them all (reduce: false).
describe("implied dependencies are not drawn (#271)", () => {
  // mutation: the reduction is skipped (every edge drawn) -> a->d drawn, implied 0 -> red
  it("hides an edge another path implies, through one step or several, and counts it", () => {
    const diamond = layoutDependencies([deps("a"), deps("b", "a"), deps("c", "a"), deps("d", "a", "b", "c")]);
    expect(diamond.edges).toEqual([{ from: "a", to: "b" }, { from: "a", to: "c" }, { from: "b", to: "d" }, { from: "c", to: "d" }]);
    expect(diamond.implied).toBe(1);
    // mutation: only a direct successor is looked through (no deeper walk) -> a->d stays drawn here -> red
    const chain = layoutDependencies([deps("a"), deps("b", "a"), deps("c", "b"), deps("d", "c", "a")]);
    expect(chain.edges).toEqual([{ from: "a", to: "b" }, { from: "b", to: "c" }, { from: "c", to: "d" }]);
    expect(chain.implied).toBe(1);
  });

  it("keeps an edge that skips a layer when no other path implies it", () => {
    const layout = layoutDependencies([deps("x"), deps("a"), deps("b", "a"), deps("c", "x", "b")]);
    expect(layout.edges).toContainEqual({ from: "x", to: "c" });
    expect(layout.implied).toBe(0);
  });

  it("keeps every edge when asked not to reduce", () => {
    const layout = layoutDependencies([deps("a"), deps("b", "a"), deps("c", "a", "b")], { reduce: false });
    expect(layout.edges).toEqual([{ from: "a", to: "b" }, { from: "a", to: "c" }, { from: "b", to: "c" }]);
    expect(layout.implied).toBe(0);
  });

  // mutation: the note is not rendered -> red
  it("draws no path for the implied edge and says one implied dependency is hidden", () => {
    const items = [workItem({ taskId: "a" }), workItem({ taskId: "b", dependencyTaskIds: ["a"] }), workItem({ taskId: "c", dependencyTaskIds: ["a", "b"] })];
    render(<ControlGroupView view={view(items)} config={config} uncertain={[]} drafts={{}} onDraft={vi.fn()} onCommand={vi.fn()} />);
    const graph = screen.getByRole("figure", { name: "Dependency graph" });
    expect([...graph.querySelectorAll("path[data-edge]")].map((path) => path.getAttribute("data-edge"))).toEqual(["a->b", "b->c"]);
    expect(within(graph).getByTestId("dep-implied").textContent).toBe("1 implied dependency hidden: another drawn path already orders these tasks");
  });

  // mutation: GroupGraph reduces too -> the board lists two edges, and a->c cannot be removed -> red
  it("lists every edge on the board's group graph, each removable", () => {
    const summary = view([]).summary;
    const groups = [{ ...summary, groupId: "a" }, { ...summary, groupId: "b", dependsOn: ["a"] }, { ...summary, groupId: "c", dependsOn: ["a", "b"] }];
    // Ruling (2026-11-18 #378): 「这次批准改写所有必要的判据」 -- GroupGraph's nodes open a group, so onOpen is required; only the prop is added
    render(<GroupGraph groups={groups as never} onCommand={vi.fn()} onOpen={vi.fn()} />);
    expect(within(screen.getByRole("list", { name: "Dependencies" })).getAllByRole("listitem").map((li) => li.firstChild?.textContent))
      .toEqual(["b waits for a", "c waits for a", "c waits for b"]);
  });
});

/**
 * Tester #606: separate arrow endpoints where multiple dependencies enter the same node.
 * Crossings between different edges remain a separate layout problem.
 */
describe("what a real DAG draws (#606)", () => {
  // A graph with both fan-in and a layer-skipping dependency.
  const dag = [
    deps("plan-directory"), deps("plan-meta"), deps("plan-readme"),
    deps("plan-dependency", "plan-meta", "plan-readme"),
    deps("plan-audit", "plan-directory", "plan-dependency"),
    deps("plan-integration", "plan-meta", "plan-readme", "plan-dependency"),
    deps("plan-cli", "plan-integration"), deps("plan-report", "plan-cli", "plan-audit"),
  ];

  it("gives every arrow into one node its own endpoint", () => {
    const geometry = graphGeometry(layoutDependencies(dag));
    const ends = new Map<string, string[]>();
    for (const edge of geometry.edges) {
      const to = geometry.nodes.find((node) => node.taskId === edge.to)!;
      const last = edge.segments.at(-1)!;
      // The end sits on the left edge of the target; its y is what overlaps when several arrows arrive.
      expect(last.to.x).toBe(to.x);
      ends.set(edge.to, [...(ends.get(edge.to) ?? []), last.to.y.toFixed(3)]);
    }
    for (const [target, ys] of ends) {
      // mutation: end every arrow at the node's middle (NODE_H / 2) -> two arrowheads share a point, red
      if (ys.length > 1) expect(new Set(ys).size, `${target} arrowheads`).toBe(ys.length);
      for (const y of ys.map(Number)) { const node = geometry.nodes.find((candidate) => candidate.taskId === target)!; expect(y).toBeGreaterThan(node.y); expect(y).toBeLessThan(node.y + node.h); }
    }
  });

  // The layout remains deterministic and keeps rows apart.
  it("keeps the rows of a layer apart and the layout deterministic", () => {
    const layout = layoutDependencies(dag);
    const geometry = graphGeometry(layout);
    for (const layer of new Set(layout.nodes.map((node) => node.layer))) {
      const ys = geometry.nodes.filter((node) => layout.nodes.find((candidate) => candidate.taskId === node.taskId)!.layer === layer).map((node) => node.y).sort((a, b) => a - b);
      for (let i = 1; i < ys.length; i += 1) expect(ys[i]! - ys[i - 1]!).toBeGreaterThan(0);
    }
    expect(layoutDependencies([...dag].reverse())).toEqual(layoutDependencies(dag));
  });

  // Tester #606 remainder: a skip-layer lane was placed below `count of tasks` rows of the layer, not below its lowest
  // row. A layer whose one task sits at row 2 (index 2) then had its lane drawn through that task.
  it("puts a skip-layer lane below the lowest row of the layer it crosses, not below its task count", () => {
    const layout = { nodes: [{ taskId: "a", layer: 0, index: 0 }, { taskId: "m", layer: 1, index: 2 }, { taskId: "z", layer: 2, index: 0 }],
      edges: [{ from: "a", to: "z" }], layers: 3, missing: 0, cycleEdges: 0, implied: 0 };
    const geometry = graphGeometry(layout as never);
    const m = geometry.nodes.find((node) => node.taskId === "m")!;
    const lane = geometry.edges[0]!.segments.find((segment) => segment.kind === "line")!;
    // mutation: place the lane by the layer's task count again -> it runs through m, red
    expect(lane.from.y).toBeGreaterThan(m.y + m.h);
    expect(geometry.height).toBeGreaterThan(lane.from.y);
  });
});

/**
 * Tester #606 criteria 1 and 6: mechanical measures on the drawn geometry (what `sampleEdge` says the page draws), not
 * only on the layout's rows. A reader sees a crossing, an edge grazing a box, or two arrowheads on one pixel; none of
 * them shows in `layoutDependencies` alone.
 */
describe("the drawn geometry of a real DAG (#606)", () => {
  type Geometry = ReturnType<typeof graphGeometry>;
  const polyline = (edge: Geometry["edges"][number]) => sampleEdge(edge.segments, 40);
  /** The two sampled paths cross when their relative heights switch inside their shared x range. */
  const pathsCross = (left: Point[], right: Point[]): boolean => {
    let i = 1, j = 1, previous = 0;
    while (i < left.length && j < right.length) {
      const a = left[i - 1]!, b = left[i]!, c = right[j - 1]!, d = right[j]!;
      const start = Math.max(a.x, c.x), end = Math.min(b.x, d.x);
      if (start < end) {
        for (const x of [start, end]) {
          const y = (from: Point, to: Point) => from.y + (to.y - from.y) * (x - from.x) / (to.x - from.x);
          const difference = y(a, b) - y(c, d);
          if (Math.abs(difference) < 1e-8) continue;
          if (previous * difference < 0) return true;
          previous = difference;
        }
      }
      if (b.x <= d.x) i += 1;
      if (d.x <= b.x) j += 1;
    }
    return false;
  };
  const visualCrossings = (geometry: Geometry): string[] => {
    const lines = geometry.edges.map((edge) => ({ name: `${edge.from}->${edge.to}`, points: polyline(edge) }));
    return lines.flatMap((left, i) => lines.slice(i + 1).filter((right) => pathsCross(left.points, right.points))
      .map((right) => `${left.name} x ${right.name}`));
  };
  /** Edges that come within `margin` px of a task box they do not join (on it, through it, or grazing its border). */
  const grazes = (geometry: Geometry, margin = 3): string[] => {
    const found = new Set<string>();
    for (const edge of geometry.edges) {
      for (const point of polyline(edge)) {
        for (const node of geometry.nodes) {
          if (node.taskId === edge.from || node.taskId === edge.to) continue;
          const dx = Math.max(node.x - point.x, 0, point.x - (node.x + node.w)), dy = Math.max(node.y - point.y, 0, point.y - (node.y + node.h));
          if (Math.hypot(dx, dy) <= margin) found.add(`${edge.from}->${edge.to} grazes ${node.taskId}`);
        }
      }
    }
    return [...found];
  };
  /** Arrowheads drawn at the same point (two edges into one node ending on one pixel). */
  const sharedArrowheads = (geometry: Geometry): string[] => {
    const at = new Map<string, string[]>();
    for (const edge of geometry.edges) {
      const end = edge.segments.at(-1)!.to;
      const key = `${Math.round(end.x)},${Math.round(end.y)}`;
      at.set(key, [...(at.get(key) ?? []), `${edge.from}->${edge.to}`]);
    }
    return [...at.values()].filter((names) => names.length > 1).map((names) => names.join(" = "));
  };

  // The 9-task graph of group g-a4533921 that #606 was filed on (Orca 345e1c03): 7 layers, 10 drawn edges, 3 implied.
  // The ledger names the layers, the drawn edges' shared ends and the crossing pair; the 10 drawn edges are inferred from those.
  // The group is gone, so the 3 implied edges are a reconstruction: any 3 an existing path implies draw the same graph.
  const realGraph = [
    deps("plan-model"),
    deps("plan-capacity", "plan-model"), deps("plan-dependency", "plan-model"),
    deps("plan-render", "plan-capacity", "plan-dependency"),
    deps("plan-cli", "plan-render"),
    deps("plan-audit", "plan-cli"), deps("plan-integration", "plan-cli", "plan-render"),
    deps("plan-readme", "plan-integration", "plan-cli"),
    deps("plan-final-verification", "plan-audit", "plan-readme", "plan-model"),
  ];

  it("lays out the filed graph as filed: 7 layers, 10 drawn edges, 3 implied, one edge skipping plan-readme's layer", () => {
    const layout = layoutDependencies(realGraph);
    const layerOf = (taskId: string) => layout.nodes.find((node) => node.taskId === taskId)!.layer;
    expect([layout.layers, layout.edges.length, layout.implied]).toEqual([7, 10, 3]);
    expect(["plan-model", "plan-capacity", "plan-render", "plan-cli", "plan-audit", "plan-readme", "plan-final-verification"].map(layerOf)).toEqual([0, 1, 2, 3, 4, 5, 6]);
    expect(layout.edges.filter((edge) => layerOf(edge.to) - layerOf(edge.from) > 1)).toEqual([{ from: "plan-audit", to: "plan-final-verification" }]);
  });

  // Criterion 1: the reported crossing (the lane of plan-audit->plan-final-verification under plan-readme against
  // plan-integration->plan-readme) is gone, and no other pair crosses: on this graph no crossing is needed.
  // mutation: count only adjacent-layer edges in dependencyLayout's crossings (not the pieces of a skip-layer edge) -> the
  // reported pair crosses again, red.
  it("draws the filed graph with no two edges crossing", () => {
    expect(visualCrossings(graphGeometry(layoutDependencies(realGraph)))).toEqual([]);
  });

  it("does not allocate crossing-score pieces for the complete transitive Board graph, which has no movable rows", () => {
    const ids = Array.from({ length: 40 }, (_, index) => `g${index.toString().padStart(2, "0")}`);
    const items = ids.map((id, index) => deps(id, ...ids.slice(0, index)));
    const get = Map.prototype.get;
    let lookups = 0;
    Map.prototype.get = function (key: unknown) { lookups += 1; return get.call(this, key); };
    let layout: ReturnType<typeof layoutDependencies>;
    try { layout = layoutDependencies(items, { reduce: false }); } finally { Map.prototype.get = get; }
    expect(layout.edges).toHaveLength(780);
    expect(layout.nodes.map((node) => node.index)).toEqual(ids.map(() => 0));
    // Mutation: always score gaps, even with fixed rows -> many more lookups than the graph traversal needs.
    expect(lookups).toBeLessThan(10_000);
  });

  it("keeps barycentric order without scoring an expensive 30-layer Board graph with two rows per layer", () => {
    const levels = Array.from({ length: 30 }, (_, index) => ["a", "b"].map((row) => `g${index.toString().padStart(2, "0")}-${row}`));
    const items = levels.flatMap((ids, index) => ids.map((id) => deps(id, ...levels.slice(0, index).flat())));
    const get = Map.prototype.get;
    let lookups = 0;
    Map.prototype.get = function (key: unknown) { lookups += 1; return get.call(this, key); };
    let layout: ReturnType<typeof layoutDependencies>;
    try { layout = layoutDependencies(items, { reduce: false }); } finally { Map.prototype.get = get; }
    expect(layout.edges).toHaveLength(1740);
    expect(layout.nodes.map(({ layer, index }) => [layer, index])).toEqual(levels.flatMap((ids, layer) => ids.map((_id, index) => [layer, index])));
    // Mutation: remove the search budget -> far more row lookups, regardless of machine speed.
    expect(lookups).toBeLessThan(20_000);
  });

  it("orders two jump lanes by where they exit instead of by destination ID", () => {
    const layout = layoutDependencies([deps("a"), deps("x"), deps("y"), deps("p", "x"), deps("q", "y"), deps("c", "a", "p"), deps("b", "a", "q")]);
    const geometry = graphGeometry(layout);
    const jumps = geometry.edges.filter((edge) => edge.from === "a");
    expect(jumps).toHaveLength(2);
    // Mutation: allocate lane order directly from layout.edges -> a->b x a->c.
    expect(visualCrossings({ ...geometry, edges: jumps })).toEqual([]);
  });

  it("orders a skip-layer arrow below a direct arrow into the same node when its lane arrives lower", () => {
    const layout = {
      nodes: [{ taskId: "a", layer: 0, index: 0 }, { taskId: "b", layer: 1, index: 1 }, { taskId: "c", layer: 2, index: 0 }],
      edges: [{ from: "a", to: "c" }, { from: "b", to: "c" }], layers: 3, missing: 0, cycleEdges: 0, implied: 0,
    };
    // Mutation: order the last gap's arrivals by source row again. Then a's low lane crosses b's direct arrow.
    expect(visualCrossings(graphGeometry(layout))).toEqual([]);
  });

  // Criteria 1 and 6: no edge runs on, through or within 3px of a box it does not join, on the filed graph and on the
  // other #606 DAG. mutation: run a skip-layer lane along the bottom edge of the layer's last row (no GAP_Y) -> red
  it.each([
    ["the filed graph", realGraph],
    ["the fan-in DAG", [deps("plan-directory"), deps("plan-meta"), deps("plan-readme"), deps("plan-dependency", "plan-meta", "plan-readme"),
      deps("plan-audit", "plan-directory", "plan-dependency"), deps("plan-integration", "plan-meta", "plan-readme", "plan-dependency"),
      deps("plan-cli", "plan-integration"), deps("plan-report", "plan-cli", "plan-audit")]],
  ] as const)("%s: no edge comes within 3px of a task it does not join, and no two arrowheads share a point", (_name, items) => {
    const geometry = graphGeometry(layoutDependencies(items));
    expect(grazes(geometry)).toEqual([]);
    // Criterion 6 (shared endpoints = 0); the filed graph had plan-render and plan-final-verification each hit twice at one point.
    // mutation: end every arrow at the node's middle -> red
    expect(sharedArrowheads(geometry)).toEqual([]);
  });

  // Criterion 5 on the filed graph: the lane that skips plan-readme's layer runs below that layer's lowest row,
  // whichever row plan-readme is given. The ledger's trap: plan-readme at row 1 put a count-placed lane on its top edge.
  // mutation: place the lane by the layer's task count again -> at row 1 the lane grazes plan-readme, red
  it("keeps the skip-layer lane clear of plan-readme at row 0 and at row 1", () => {
    const layout = layoutDependencies(realGraph);
    for (const row of [0, 1]) {
      const moved = { ...layout, nodes: layout.nodes.map((node) => node.taskId === "plan-readme" ? { ...node, index: row } : node) };
      expect(grazes(graphGeometry(moved)), `plan-readme at row ${row}`).toEqual([]);
    }
  });

  // The measures themselves can go red (Rule 9), each on a drawing made to have exactly its defect.
  it("each measure reports the defect it is for", () => {
    const line = (from: Point, to: Point) => ({ kind: "line" as const, from, to });
    const box = (taskId: string, x: number, y: number) => ({ taskId, x, y, w: 10, h: 10 });
    const drawing = (edges: Geometry["edges"]): Geometry => ({ width: 100, height: 100, nodes: [box("a", 0, 0), box("b", 90, 0), box("m", 40, 60)], edges });
    // Two edges in an X (the crossing sits exactly on a sample), and two that share only a start.
    expect(visualCrossings(drawing([{ from: "a", to: "b", segments: [line({ x: 10, y: 5 }, { x: 90, y: 55 })] }, { from: "m", to: "b", segments: [line({ x: 10, y: 55 }, { x: 90, y: 5 })] }])))
      .toEqual(["a->b x m->b"]);
    expect(visualCrossings(drawing([{ from: "a", to: "b", segments: [line({ x: 10, y: 5 }, { x: 90, y: 5 })] }, { from: "a", to: "m", segments: [line({ x: 10, y: 5 }, { x: 40, y: 60 })] }]))).toEqual([]);
    // One edge 2px above m's top border (a graze), one 4px above it (clear).
    expect(grazes(drawing([{ from: "a", to: "b", segments: [line({ x: 10, y: 58 }, { x: 90, y: 58 })] }]))).toEqual(["a->b grazes m"]);
    expect(grazes(drawing([{ from: "a", to: "b", segments: [line({ x: 10, y: 56 }, { x: 90, y: 56 })] }]))).toEqual([]);
    // Two arrows ending on one point of b.
    expect(sharedArrowheads(drawing([{ from: "a", to: "b", segments: [line({ x: 10, y: 5 }, { x: 90, y: 5 })] }, { from: "m", to: "b", segments: [line({ x: 50, y: 60 }, { x: 90, y: 5 })] }])))
      .toEqual(["a->b = m->b"]);
  });
});
