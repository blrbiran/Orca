import { isAbsolute, relative, resolve } from "node:path";
import { EntryRejection } from "../../entry/envelope.js";
import { panelAnswered } from "../output.js";
import type { LocalIo, LocalResult, ParsedArgs } from "../types.js";

/** CLI v2 spec §14 R4: the socket's plans route; the path is sent relative to the project root, as the Web form sends it. */
export async function runRegisterPlan(args: ParsedArgs, io: LocalIo): Promise<LocalResult> {
  const { contextFor, openSession } = await import("../panelCommand.js");
  const { requestOverSocket } = await import("../../entry/socketClient.js");
  const session = openSession(args, io);
  const project = await contextFor(args, io, session, {}).project();
  const path = relative(project.path, resolve(io.cwd, String(args.positionals.path)));
  if (path === "" || path.startsWith("..") || isAbsolute(path)) throw new EntryRejection("control-cli-argument-invalid", `${String(args.positionals.path)} is not inside the project ${project.projectKey} (${project.path})`);
  return panelAnswered(await requestOverSocket({ socketPath: session.socketPath, method: "POST", path: `projects/${encodeURIComponent(project.projectKey)}/plans`, client: session.client, headers: session.headers, body: { path } }), (body) => JSON.stringify(body));
}
