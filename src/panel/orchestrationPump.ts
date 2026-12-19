import { deliverSchedulerWakes, type WakeHandlers } from "../control/dispatch.js";
import type { AdmissionGate } from "../control/admissionGate.js";
import { advanceGroupMembership } from "../control/groupMembershipBackfill.js";
import { ControlError, type KnownControlErrorCode } from "../control/errors.js";
import { GroupMembershipExitRefusal, inspectGroupMembership, removeGroupMembership } from "../control/groupMembershipSchema.js";
import { archiveAdmission } from "../control/driverCore.js";
import type { ExecutionDriver } from "../control/executionDriver.js";
import { ORCHESTRATION_ACTOR } from "../control/orchestration.js";
import type { ImportCommand, ImportOrigin } from "../control/planImport.js";
import { publishPending } from "../control/projection.js";
import { firedGroupId } from "../control/schedules/model.js";
import type { SchedulePassDeps } from "../control/schedules/pass.js";
import type { ControlStore } from "../control/store.js";
import { inspectTerminalCounts, TerminalCountsRefusal } from "../control/terminalCountsSchema.js";
import type { WebControlService } from "../control/webService.js";
import type { WebCommandResult } from "../control/webServiceTypes.js";
import { registeredDirProject } from "../flow/flowCommands.js";
import { advanceFlowRuns, startFlowRun } from "../flow/kernel.js";
import { outsideFlowLane } from "../flow/lane.js";
import { withAdmission } from "./controlLifecycle.js";
import type { PanelFlow } from "./flowAssembly.js";

interface OrchestrationPumpDeps {
  store: ControlStore;
  service: WebControlService;
  admissionGate: AdmissionGate;
  wakeHandlers: WakeHandlers;
  getDriver: () => ExecutionDriver | null;
  getFlow: () => PanelFlow | null;
  flowProjects: () => ReadonlyArray<{ repoId: string; path: string }>;
  startCorrectionExport: () => void;
  startArtifactsSizing: () => void;
  /** #644 / #646: the orchestration setting `membershipIndex`, read per pass so turning it off stops the writer at once. */
  membershipIndex: () => boolean;
}

export function createOrchestrationPump(deps: OrchestrationPumpDeps) {
  const { store, service, admissionGate, wakeHandlers, getDriver, getFlow, flowProjects } = deps;
  // One pass drains the table. Re-entrant calls join it without queuing another pass.
  let inFlight: Promise<void> | null = null;
  // A pass-level failure is logged once; a catalogue failure is handled by its actual reader.
  let flowFailure: string | null = null;
  const flowFailed = (message: string): void => {
    if (message === flowFailure) return;
    flowFailure = message;
    process.stderr.write(`orca-control: flow pass failed: ${message}\n`);
  };
  const flowPass = async (flow: PanelFlow): Promise<void> => {
    try { await outsideFlowLane(() => advanceFlowRuns(flow.deps)); flowFailure = null; }
    catch (error) { flowFailed(error instanceof Error ? error.message : String(error)); }
  };
  const pump = (): Promise<void> => {
    if (inFlight !== null) return inFlight;
    deps.startCorrectionExport();
    deps.startArtifactsSizing();
    const flow = getFlow();
    // Through the admission gate like every other write, so a pass cannot slip a claim past a
    // shutdown that has already begun draining.
    // Kanban spec 2026-10-20 §3.1: with a driver, confirmed groups start on their own before the wakes are delivered (each
    // start is the service's own start path, which takes the admission gate itself). Without one nothing would run them.
    // System debug task spec 2026-10-21: Orca's own debug groups (the escalation ladder) are opened, confirmed and folded
    // first, so one that was just confirmed starts in the same pass; a due integration check (kanban §7 layer 1) is
    // started without being waited for.
    // Flow engine spec §8.2: flow runs advance at their step boundaries before the auto-start pass, so a child a step just
    // opened and confirmed starts in the same pass.
    const autoStart = getDriver() === null || flow === null ? Promise.resolve() : service.systemDebugPass().then(() => service.checksPass())
      // Scheduled flows and groups spec §7.1: fires are decided after the checks and before the flow pass, so a flow run a
      // fire just started advances in this same pump. Its own catch keeps a bad schedule from skipping the flow pass.
      .then(() => schedulesStep(service, {
        startFlow: flowScheduleStarter(flow, flowProjects, admissionGate),
        // §9.1: a group fire is one booked import through the service's own import path, as orca-auto.
        startGroup: groupScheduleStarter((command, origin) => service.importPlan(command, origin)),
      }))
      // A flow error never skips the auto-start pass of every other group (advanceFlowRuns records a run's own error on it).
      .then(() => flowPass(flow))
      // Tester round 2 spec §7.2: unlimited-token groups a person created are confirmed before the auto-start pass, so one
      // confirmed here starts in the same pass. Refusals are booked (one per proposal version) and written here.
      .then(() => autoConfirmStep(service))
      .then(() => service.autoStart()).then(() => service.autoResolveIntegrationConflicts()).then(() => undefined, (error: unknown) => {
      process.stderr.write(`orca-control: auto-start pass failed: ${error instanceof Error ? error.message : String(error)}\n`);
    });
    const pass = autoStart.then(() => withAdmission({ admissionGate }, () => deliverSchedulerWakes(store, wakeHandlers)))
      // A delivered wake is a claimed run the driver can now start (spec §2.1).
      .then((delivery) => { if (delivery.delivered.length > 0) getDriver()?.kick(); }, () => undefined)
      // Issue #126: a usage event of a requirement call or a blocked run queues a group-handoff projection that only a
      // task settle (or a restart) used to deliver; every pass now drains what is pending (one SELECT when nothing is).
      .then(() => publishPending(store, archiveAdmission({ admissionGate })).catch((error: unknown) => {
        process.stderr.write(`orca-control: projection pass failed: ${error instanceof Error ? error.message : String(error)}\n`);
      }))
      // #644 / #646: one bounded builder turn, inside the gate so a turn in flight is drained at shutdown like any other
      // write. After the projection pass, so the index never runs ahead of the rows the projection is about to publish.
      .then(() => { withAdmission({ admissionGate }, () => membershipStep(store, deps.membershipIndex())); })
      .finally(() => { inFlight = null; });
    inFlight = pass;
    return pass;
  };

  return { pump, activePass: () => inFlight };
}

/**
 * Tester round 2 spec §7.2 (review M1): the pump's automatic-confirm step. Refusals (booked, one per proposal version) are
 * written one line each; a pass that fails is written and swallowed, so the auto-start and integration-conflict passes
 * chained after it still run.
 */
export function autoConfirmStep(
  service: { autoConfirmUnlimitedPass(): Promise<{ refused: Array<{ groupId: string; code: string }> }> },
  write: (line: string) => void = (line) => { process.stderr.write(line); },
): Promise<void> {
  return service.autoConfirmUnlimitedPass().then(({ refused }) => {
    for (const { groupId, code } of refused) write(`${new Date().toISOString()} orca-control: automatic confirm of ${groupId} refused: ${code}\n`);
  }, (error: unknown) => { write(`orca-control: automatic confirm pass failed: ${error instanceof Error ? error.message : String(error)}\n`); });
}

/**
 * #644 / #646 (spec 2026-12-05-open-membership-cursor-safety-design.md §"Classification and bounded maintenance", plan
 * 2026-12-05-open-membership-snapshot.md Task 2): one bounded maintenance turn for the opt-in derived membership index.
 *
 * One turn writes at most `keysPerTurn` (128) keys, selected/written/anchored in ONE transaction by
 * `advanceGroupMembership` itself; this step never opens a transaction of its own. The pump runs it once per pass, so a
 * large store backfills over passes and never in a request. `enabled` is read by the caller from the orchestration
 * settings each pass (a setting, not a boot fact: turning it off must stop the writer without a restart).
 *
 * Tester #671: a derived index that is off does not exist. Off, the turn removes an installed index once (its triggers
 * would otherwise keep recording every group write as dirty for nobody), through the same removal `membership-exit` uses;
 * turning the setting on again rebuilds it from nothing by the install-and-backfill path above, and reads scan until it
 * is complete. Off with nothing installed, the turn is two schema reads.
 *
 * A refusal is written once per distinct reason, the same shape `autoConfirmStep` uses, and never fails the pass: a store
 * whose runtime the index cannot be proven against keeps serving the legacy read.
 */
export function membershipStep(
  store: ControlStore,
  enabled: boolean,
  write: (line: string) => void = (line) => { process.stderr.write(line); },
): { kind: "skipped" } | { kind: "removed"; objects: string[] } | { kind: "pending" | "ready"; visited: number } | { kind: "refused"; reason: string } | { kind: "failed"; reason: string } {
  if (!enabled) {
    try {
      if (inspectGroupMembership(store.db).length === 0 && inspectTerminalCounts(store.db).length === 0) return { kind: "skipped" };
      return { kind: "removed", objects: removeGroupMembership(store) };
    } catch (error) {
      if (error instanceof GroupMembershipExitRefusal || error instanceof TerminalCountsRefusal) return failOnce(error.code, write);
      return failOnce(`membership removal failed: ${error instanceof Error ? error.message : String(error)}`, write);
    }
  }
  let result;
  try { result = advanceGroupMembership(store); }
  // A closed or re-owned store (shutdown mid-pass) is not a reason to reject the pump's promise: the next process's first
  // pass resumes from the committed anchor. Written rather than swallowed, because a turn that never runs is otherwise
  // invisible (Rule 12).
  catch (error) { return failOnce(`membership turn failed: ${error instanceof Error ? error.message : String(error)}`, write); }
  if (result.kind !== "refused") return result;
  return failOnce(result.reason, write);
}

/**
 * One line per CHANGE of reason, the shape the flow pass uses for the same job (`flowFailure`): a projection refused for
 * a permanent reason must not write a line every five seconds, and a refusal that changes must be seen. Exported so a
 * criterion can reset it between stores.
 */
let membershipFailure: string | null = null;
function failOnce(reason: string, write: (line: string) => void) {
  if (reason !== membershipFailure) { membershipFailure = reason; write(`${new Date().toISOString()} orca-control: membership index refused: ${reason}\n`); }
  return { kind: "refused" as const, reason };
}
export function resetMembershipFailureLog(): void { membershipFailure = null; }

/**
 * Scheduled flows and groups spec §7, §8 step 7: a flow fire's starter. The project's folder is resolved through the
 * registry at fire time; the run is started by `orca-auto` through `schedule:<id>`, its id derived from the fire's
 * commandId so a re-run after a crash finds the same run. The start enters the admission gate like every other write;
 * a draining panel is not a refusal of the start, so the fire stays `starting` for the next process. The template-version
 * check and the effect clamp are Task 7's.
 */
export function flowScheduleStarter(
  flow: PanelFlow, projects: () => ReadonlyArray<{ repoId: string; path: string }>, admissionGate: AdmissionGate,
): NonNullable<SchedulePassDeps["startFlow"]> {
  return async (fire, schedule) => {
    const start = schedule.start;
    const commandId = fire.body.commandId;
    if (schedule.kind !== "flow" || start.kind !== "flow" || commandId === undefined) throw new ControlError("control-target-not-allowed");
    const project = projects().find((entry) => entry.repoId === schedule.projectId);
    if (project === undefined) throw new ControlError("flow-dir-unregistered", schedule.projectId);
    const projectId = await registeredDirProject(projects(), project.path, schedule.projectId);
    let started: { flowRunId: string; groupId: string };
    try {
      started = await withAdmission({ admissionGate }, () => startFlowRun(flow.deps, {
        templateRef: start.template, dir: project.path, projectId, params: start.params,
        ...(start.clarify === undefined ? {} : { clarify: start.clarify }),
        ...(start.unattended === undefined ? {} : { unattended: start.unattended }),
        ...(start.pool === undefined ? {} : { pool: start.pool }),
        by: "orca-auto", via: `schedule:${schedule.id}`, operatorId: schedule.enabledBy, idempotencyKey: commandId,
        origin: { kind: "schedule", scheduleId: schedule.id, slot: fire.slot },
      }));
    } catch (error) {
      // The gate refuses by throwing `panel-draining`; rethrown as a plain error it is a crash, never a booked refusal.
      if (error instanceof ControlError && error.code === "panel-draining") throw new Error("panel-draining: the fire stays starting");
      throw error;
    }
    return { flowRunId: started.flowRunId };
  };
}

/**
 * Scheduled flows and groups spec §9.1: a group fire's starter. Exactly one `import-plan` command goes through the
 * service's import path (booked, replayable, every check of a person's import applies) as `orca-auto`, with the fire's
 * command id, the pinned library version and the values the owner authorised on the schedule. The imported group's id is
 * the fire's deterministic `sgrp-` id. A refusal is a `ControlError`; a draining panel is not a refusal, so the fire
 * stays `starting` for the next process. The import is the only command a schedule's group path sends (no confirm, C7).
 */
export function groupScheduleStarter(
  importScheduledPlan: (command: ImportCommand, origin: ImportOrigin) => Promise<WebCommandResult>,
): NonNullable<SchedulePassDeps["startGroup"]> {
  return async (fire, schedule) => {
    const start = schedule.start;
    const commandId = fire.body.commandId;
    if (schedule.kind !== "group" || start.kind !== "group" || commandId === undefined) throw new ControlError("control-target-not-allowed");
    const groupId = firedGroupId(schedule.id, fire.slot);
    const command: ImportCommand = {
      schema: "orca-raw-command-v1", commandId, actorId: ORCHESTRATION_ACTOR, expectedRevision: 0, verb: "import-plan",
      target: { kind: "group", groupId },
      payload: {
        groupId, repoId: schedule.projectId, libraryEntry: { entryId: start.entryId, sha256: start.sha256 },
        tokenLimit: start.tokenLimit, integration: start.integration,
      },
    };
    let result: WebCommandResult;
    try { result = await importScheduledPlan(command, { kind: "schedule", scheduleId: schedule.id, slot: fire.slot }); }
    catch (error) {
      // The gate refuses by throwing `panel-draining`; rethrown as a plain error it is a crash, never a booked refusal.
      if (error instanceof ControlError && error.code === "panel-draining") throw new Error("panel-draining: the fire stays starting");
      throw error;
    }
    if ("error" in result) {
      if (result.error.code === "panel-draining") throw new Error("panel-draining: the fire stays starting");
      throw new ControlError(result.error.code as KnownControlErrorCode, result.error.message);
    }
    return { groupId };
  };
}

/**
 * Scheduled flows and groups spec §7.1: the pump's scheduler step, with the same swallow-and-write shape as
 * `autoConfirmStep`, so the flow pass chained after it still runs when one schedule is unreadable. A crash the pass
 * isolated is written one line each.
 */
export function schedulesStep(
  service: { schedulesPass(starters?: Omit<SchedulePassDeps, "store" | "now">): Promise<{ crashes: string[] }> },
  starters: Omit<SchedulePassDeps, "store" | "now">,
  write: (line: string) => void = (line) => { process.stderr.write(line); },
): Promise<void> {
  return service.schedulesPass(starters).then(({ crashes }) => {
    for (const crash of crashes) write(`orca-control: schedule ${crash}\n`);
  }, (error: unknown) => {
    write(`orca-control: schedules pass failed: ${error instanceof Error ? error.message : String(error)}\n`);
  });
}
