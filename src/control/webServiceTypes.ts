import type { FlowDeps } from "../flow/kernel.js";
import type { ExecutionPort } from "./executionPort.js";
import type { DirProjectOf } from "./dirGroup.js";
import type { MultiDirProjectOf } from "./multiGroup.js";
import type { AsyncImportDeps } from "./planImport.js";
import type { SyncskillOptions } from "../skills/syncskill.js";
import type { CommandLookupV1 } from "./webProtocol.js";
import type { AdmissionGate } from "./admissionGate.js";

export type WebCommandResult = CommandLookupV1["body"];

/**
 * What only the panel knows, handed to the control service by the panel (server.ts → controlAssembly.ts): the project key
 * `/api/corrections` records under, its clock, and its review marks. The panel routes call the same functions
 * (src/panel/api.ts panelCorrections), so a correction recorded or withdrawn either way leaves the same rows.
 */
export interface PanelCorrections {
  /** The panel's project key of a configured repository (`--repo` key or registry slug); null when it holds none. */
  projectKeyOf(repoId: string): string | null;
  now(): Date;
  /**
   * POST /api/corrections/withdraw's precondition, one function for the route and the verb (decisions review withdraw
   * spec §5.2): the correction's decision must be one the panel's discovery lists, and then the ids that same scan sees
   * closed (an `overturned` row in a discovered ledger names them). The closed set is only sound for a listed decision.
   */
  withdrawPrecondition(correctionId: string): Promise<{ kind: "not-listed"; projectKey: string; decisionId: string } | { kind: "ok"; closed: ReadonlySet<string> }>;
  /** POST /api/corrections's `reviewed` mark, written after the correction (decisions review withdraw §5.4 rests on it). */
  markReviewed(row: { projectKey: string; decisionId: string; by: string }): Promise<void>;
  /** POST /api/corrections/withdraw's §5.4 step: the review goes with the correction unless another open one of `by`'s remains. */
  withdrawReview(row: { projectKey: string; decisionId: string; by: string }, closed: ReadonlySet<string>): Promise<"written" | "duplicate" | "skipped">;
}

export interface WebServiceDeps extends AsyncImportDeps {
  admissionGate?: AdmissionGate; now?: () => Date; knownRepository?: (repoId: string) => boolean;
  /** Integration spec §3.3: a known repository's path, for the git checks that run before a setter's transaction. */
  resolveRepository?: (repoId: string) => string;
  /** Agent selection spec §6.4 (W6-19): the same port the panel's profiles use; confirm resolves selections through it. */
  port: Pick<ExecutionPort, "resolveAgent" | "listAgents" | "readFeatures" | "observeAgentInstallations" | "previewAgentInstallations" | "applyAgentInstallations">;
  /** Syncskill integration spec §10.5: confirm looks up each declared profile through it. Absent means not configured. */
  syncskill?: SyncskillOptions;
  /**
   * Control run decisions plan Task 10: where reject-pending-decision records its correction (the panel's
   * correctionsDir, Rule 17), and as whom: the panel's resolved identity `/api/corrections` stamps (cross-plan
   * resolution 1). Either absent, reject is refused corrections-store-unconfigured.
   */
  correctionsDir?: string;
  correctionsBy?: string;
  /**
   * Task setup and check retry spec §4.7 (final-review fix wave, I1): collects a run's task results again (the driver's
   * collector). The ladder pass calls it for a run it holds; absent (no driver), nothing is collected again.
   */
  scheduleTaskResults?: (runId: string) => void;
  /** Flow engine spec §14.2: the flow kernel's production ports (a panel with an execution driver); null: none. */
  flowDeps?: () => FlowDeps | null;
  /** Review finding I4: the registered `dir` projects a flow may start on (their settings key and folder); absent: none. */
  flowProjects?: () => ReadonlyArray<{ repoId: string; path: string }>;
  /**
   * Dir-requirements spec §5.1-§5.2: the registered `dir` project a repo id names (the panel builds it from the same
   * projects-file entries as flowProjects); absent, every project is a repository. Read by requirement-open (the frozen
   * dir workspace), import-plan and the debug opens (refused), and the route's dispatched-run payload check.
   */
  dirProjectOf?: DirProjectOf;
  /**
   * Multi-directory projects spec §4.3, §5.2: a multi-dir repo id has no single path (the settings setters refuse it) and
   * its members are what requirement-open freezes. Absent, no id is a multi id.
   */
  multiDirRepoId?: (repoId: string) => boolean;
  multiDirProjectOf?: MultiDirProjectOf;
  /** Debug task plan Task 11: what correction-record/-withdraw need from the panel (correctionCommands.ts). Absent, both refuse corrections-store-unconfigured. */
  panelCorrections?: PanelCorrections;
  /**
   * Debug task plan Task 6: every configured repository with its trusted path, for correction-debug-open's lookup of the
   * repository whose projectKey a correction names. Absent, no repository matches (correction-repository-unknown).
   */
  listRepositories?: () => Array<{ repoId: string; path: string }>;
  /**
   * #670 orphan GC spec R2.1: the registry this panel process answers for -- its projects file's keys plus every mounted
   * repository. Absent (a `--repo` panel, no projects file): `orca gc --orphans --apply` is refused.
   */
  orphanRegistry?: () => import("./orphanGc.js").OrphanRegistry;
  /** Debug task plan Task 6 (fix round 1): the repoId the panel gives a project key (controlRepoKey); absent, only remote-derived keys match. */
  repoIdOfProjectKey?: (projectKey: string) => string;
  /** Test seams into approve's and reject's git/store steps (decisionCommands.ts), passed through unchanged. */
  decisionSeams?: { beforeCas?: () => Promise<void>; beforeRecord?: () => Promise<void>; beforeOpen?: () => Promise<void> };
}
