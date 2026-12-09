/**
 * #644 round eight R8-5 (spine-remainder spec §3 R8-5): the Web's check of a `GET …/suite-count-evidence` answer, in plain
 * TypeScript so the browser bundle does not carry zod. It accepts exactly what the server's
 * `suiteCountEvidenceViewSchema` (src/control/suiteCountEvidenceProtocol.ts) accepts; tests/shared/suiteCountEvidence.test.ts
 * runs one corpus through both and requires the same verdict for every value.
 */
import type { SuiteCountEvidenceView } from "../control/suiteCountEvidenceProtocol.js";

type Rec = Record<string, unknown>;
const SHA = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const ID = /^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/;

const isRecord = (x: unknown): x is Rec => typeof x === "object" && x !== null && !Array.isArray(x);
/** The object has exactly these keys (zod's `.strict()`); every value is then checked by the caller. */
const keysAre = (x: Rec, keys: readonly string[]): boolean => {
  const own = Object.keys(x);
  return own.length === keys.length && keys.every((key) => Object.prototype.hasOwnProperty.call(x, key));
};
const safeInteger = (x: unknown): x is number => typeof x === "number" && Number.isInteger(x) && x >= 0 && x <= Number.MAX_SAFE_INTEGER;
const sha = (x: unknown): x is string => typeof x === "string" && SHA.test(x);
const nonEmpty = (x: unknown): x is string => typeof x === "string" && x.length >= 1;
const id = (x: unknown): x is string => typeof x === "string" && x.length >= 1 && x.length <= 200 && ID.test(x);
const oneOf = (x: unknown, values: readonly string[]): boolean => typeof x === "string" && values.includes(x);

function tipEvidence(x: unknown): boolean {
  if (!isRecord(x)) return false;
  switch (x.state) {
    case "not-recorded": return keysAre(x, ["state"]);
    case "not-run": return keysAre(x, ["state", "tip", "at", "why"]) && x.tip === null && safeInteger(x.at) && oneOf(x.why, ["dir", "multi-repo", "work-branch-missing"]);
    case "evidence-unknown": case "suite-not-set": case "suite-not-run": return keysAre(x, ["state", "tip", "at"]) && sha(x.tip) && safeInteger(x.at);
    case "unverified": return keysAre(x, ["state", "tip", "at", "command"]) && sha(x.tip) && safeInteger(x.at) && nonEmpty(x.command);
    default: return false;
  }
}

function deliveredEvidence(x: unknown): boolean {
  if (!isRecord(x)) return false;
  switch (x.state) {
    case "no-target": return keysAre(x, ["state"]);
    case "record-not-current": return keysAre(x, ["state", "tip", "commit"]) && sha(x.tip) && sha(x.commit);
    case "not-needed": case "evidence-unknown": case "suite-not-run": case "unverified":
      return keysAre(x, ["state", "tip", "commit", "at"]) && sha(x.tip) && sha(x.commit) && safeInteger(x.at);
    case "same-tree": return keysAre(x, ["state", "tip", "commit", "at", "source"]) && sha(x.tip) && sha(x.commit) && safeInteger(x.at) && tipEvidence(x.source);
    default: return false;
  }
}

export function isSuiteCountEvidenceView(x: unknown): x is SuiteCountEvidenceView {
  return isRecord(x) && keysAre(x, ["schema", "epoch", "groupId", "projectionSeq", "tip", "delivered"])
    && x.schema === "orca-suite-count-evidence-v1" && nonEmpty(x.epoch) && id(x.groupId)
    && safeInteger(x.projectionSeq) && x.projectionSeq > 0 && tipEvidence(x.tip) && deliveredEvidence(x.delivered);
}
