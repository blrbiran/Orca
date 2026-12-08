import type { FlowDeps } from "../flow/kernel.js";
import type { ExecutionPort } from "./executionPort.js";
import type { DirProjectOf } from "./dirGroup.js";
import type { MultiDirProjectOf } from "./multiGroup.js";
import type { AsyncImportDeps } from "./planImport.js";
import type { PanelCorrections } from "./correctionCommands.js";
import type { SyncskillOptions } from "../skills/syncskill.js";
import type { CommandLookupV1 } from "./webProtocol.js";
import type { AdmissionGate } from "./admissionGate.js";

export type WebCommandResult = CommandLookupV1["body"];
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
  /** Debug task plan Task 6 (fix round 1): the repoId the panel gives a project key (controlRepoKey); absent, only remote-derived keys match. */
  repoIdOfProjectKey?: (projectKey: string) => string;
  /** Test seams into approve's and reject's git/store steps (decisionCommands.ts), passed through unchanged. */
  decisionSeams?: { beforeCas?: () => Promise<void>; beforeRecord?: () => Promise<void>; beforeOpen?: () => Promise<void> };
}
