import type { CliResponseV1 } from "../entry/envelope.js";

// A leaf (#644 round seven): the command registry's read rows catch it, so the registry, and with it `orca --help`,
// would otherwise load the whole panel session client (panelCommand.ts re-exports it).
/** A read the panel answered with an error; printed as the panel's answer (exit 2). */
export class PanelAnswer extends Error {
  constructor(readonly response: CliResponseV1) { super(`the panel answered ${response.status}`); }
}
