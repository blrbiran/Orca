import type { CommandVerbV1 } from "../control/webProtocol.js";
import { AGENT_SETTLE_NOTE } from "../control/commandClient.js";
import {
  HUMAN_ONLY_FIELDS as DERIVED_HUMAN_ONLY_FIELDS,
  SOCKET_TIER as DERIVED_SOCKET_TIER,
  VERB_ACCESS as DERIVED_VERB_ACCESS,
} from "./derivedAccess.js";

/**
 * Accounts spec §3.5 (extends agent entry spec §5, human ruling H3): every command verb and who may send it. `any`: every
 * principal; `human-only`: only a principal the permission table (permissions.ts) lets do human-only actions -- set a
 * group's budget amount, the bound every other command stays under; `panel`: issued by the panel itself, no route sends
 * it. A Record, so a new verb has no default: it does not compile until it is classified here.
 */
// S1 batch 2f (#644): the tier of every verb is the operation descriptor's `access` field; this view keeps the old name
// and record shape so the panel's callers (permissions.ts) read one table. The three escape-hatch verbs have no route and
// therefore no descriptor row; derivedAccess supplies them explicitly.
export const VERB_ACCESS: Readonly<Record<CommandVerbV1, "any" | "human-only" | "panel">> = DERIVED_VERB_ACCESS;
/**
 * Review finding I4 (controller's call, flagged for the human): verbs any principal may send that a run Orca dispatched is
 * still refused -- a dispatched run must not start a flow (it would spend and write a folder nobody attends).
 */
export const DISPATCHED_RUN_REFUSED: ReadonlySet<CommandVerbV1> = new Set<CommandVerbV1>(["flow-start"]);
export const HUMAN_ONLY_VERBS: readonly CommandVerbV1[] =
  (Object.keys(VERB_ACCESS) as CommandVerbV1[]).filter((verb) => VERB_ACCESS[verb] === "human-only");
export const HUMAN_ONLY_FIELDS: Readonly<Partial<Record<CommandVerbV1, readonly string[]>>> = DERIVED_HUMAN_ONLY_FIELDS;
/**
 * CLI v2 spec §15.1: the control socket's tier for each human-only entry (a verb, or `verb.field`), the table's code mirror.
 * `open`: the socket agent may send it (a person acts through their agent, the human ruled); `token`: only with a person
 * token (Task 11) -- setting where work goes, a command Orca runs outside the sandbox, a budget or spend amount, an agent
 * update. A predicate reads the raw payload: what it cannot read is `token` (the stricter tier; the schema refuses it
 * later). Web members are not tiered (I3): they keep the refusals above. A run Orca dispatched is refused every entry
 * (§15.4, permissions.ts). tests/panel/accessMatrix.test.ts fails when an entry above has no row here.
 *
 * Gaps spec §6.3, §13: a row may also be a predicate on an `any` verb (`flow-message`, the first): what it calls `token`
 * wants a person token on the socket and is refused to a run Orca dispatched, exactly as a human-only entry; what it calls
 * `open` is the verb as before. Web members are not tiered: an `any` verb stays theirs. Its token entries: a defer releasing
 * a held effect, and pause, resume and note (live transcript spec §10.5.3).
 */
export type SocketTier = "open" | "token";
type Payload = Readonly<Record<string, unknown>>;
export const SOCKET_TIER: Readonly<Record<string, SocketTier | ((payload: Payload) => SocketTier)>> = DERIVED_SOCKET_TIER;

/**
 * Tester follow-up E §8: what the `control-person-token-required` refusal adds for a verb an agent may send in another
 * form without a token, so the refusal says which (every other verb's refusal is unchanged).
 */
export const SOCKET_TOKEN_NOTE: Readonly<Partial<Record<CommandVerbV1, string>>> = {
  "settle-unknown-usage": AGENT_SETTLE_NOTE,
};

/** The socket tier of a command: `token` when any human-only entry it carries is (an entry with no row is `token`); null when it carries none. */
export function socketTier(verb: CommandVerbV1, payload: unknown): SocketTier | null {
  const object: Payload = typeof payload === "object" && payload !== null && !Array.isArray(payload) ? payload as Payload : {};
  const entries = [
    // A human-only verb, or (gaps spec §13) an `any` verb with a predicate row.
    ...(HUMAN_ONLY_VERBS.includes(verb) || (VERB_ACCESS[verb] === "any" && Object.hasOwn(SOCKET_TIER, verb)) ? [verb as string] : []),
    ...(HUMAN_ONLY_FIELDS[verb] ?? []).filter((field) => Object.hasOwn(object, field)).map((field) => `${verb}.${field}`),
  ];
  if (entries.length === 0) return null;
  return entries.some((entry) => {
    const rule = SOCKET_TIER[entry];
    return rule === undefined || (typeof rule === "function" ? rule(object) : rule) === "token";
  }) ? "token" : "open";
}

/** Spec §5 / C19: an amount field an agent may send, with the reason. */
export const AGENT_AMOUNT_FIELDS: Readonly<Record<string, string>> = {
  "set-orchestration-settings:agentTopUpCap": "The owner allows attended agents to tune the global top-up cap; the command ledger records who changed it, and each retry remains bounded by its confirmed contract.",
};

/** The refusal for a principal that may not do human-only actions (permissions.ts decides who); null when it is not human-only. */
export function humanOnlyRefusal(verb: CommandVerbV1, payload: unknown):
  { code: "control-verb-human-only" | "control-field-human-only"; message: string } | null {
  if (HUMAN_ONLY_VERBS.includes(verb)) return { code: "control-verb-human-only", message: `${verb} is done by an owner logged in to the Web UI.` };
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) return null;
  const field = (HUMAN_ONLY_FIELDS[verb] ?? []).find((name) => Object.hasOwn(payload, name));
  return field === undefined ? null : { code: "control-field-human-only", message: `${verb}.${field} is set by an owner logged in to the Web UI; send the command without it.` };
}
