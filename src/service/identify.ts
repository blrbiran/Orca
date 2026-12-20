import { requestOverSocket } from "../entry/socketClient.js";
import { EntryRejection } from "../entry/envelope.js";
import { readPanelJson, type PanelJsonV1 } from "./instance.js";

export type Identity = { answering: true; panel: PanelJsonV1 } | { answering: false; panel: PanelJsonV1 | null; reason: string };

/** Spec §5 / plan D12: a real request to the panel panel.json names -- over its socket, else GET / on its url. */
export async function identifyPanel(panelJsonFile: string): Promise<Identity> {
  let read: ReturnType<typeof readPanelJson>;
  // A read that fails other than ENOENT (EACCES, ENOTDIR, EISDIR) is a reason to print, not a crash of `status`.
  try { read = readPanelJson(panelJsonFile); }
  catch (error) { return { answering: false, panel: null, reason: `panel.json unreadable: ${error instanceof Error ? error.message : String(error)}` }; }
  if (read.kind === "missing") return { answering: false, panel: null, reason: `no panel.json at ${panelJsonFile}` };
  if (read.kind === "invalid") return { answering: false, panel: null, reason: `panel.json invalid: ${read.reason}` };
  const panel = read.body;
  try {
    if (panel.socketPath !== null) {
      // One-build spec 2026-12-20 D5': liveness asks the bounded health read (store PRAGMAs and counters), never the
      // summary, which derives every group (~1 MB at 200 archived groups) -- and waitForPanel asks every 200 ms. A panel
      // too old to have the route still answered the request: route-not-found is an answer.
      const answer = await requestOverSocket({ socketPath: panel.socketPath, method: "GET", path: "health", client: "cli:orca-service-status", timeoutMs: 5_000 });
      if (answer.status === 200) return { answering: true, panel };
      const code = (answer.body as { error?: { code?: unknown } } | null)?.error?.code;
      return answer.status === 404 && code === "route-not-found" ? { answering: true, panel } : { answering: false, panel, reason: `health answered ${answer.status}` };
    }
    const response = await fetch(`${panel.url}/`, { signal: AbortSignal.timeout(5_000) });
    return response.status === 200 ? { answering: true, panel } : { answering: false, panel, reason: `GET / answered ${response.status}` };
  } catch (error) {
    return { answering: false, panel, reason: error instanceof EntryRejection ? `${error.code}: ${error.message}` : String(error) };
  }
}
