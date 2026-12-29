/**
 * Spec 2026-10-08 §2.2(a), (b): what a refusal and a blocked run's reason say in the reader's language. A refused plan's
 * detail is a list (one item per line, src/scheduler/planFile.ts); each item becomes a line a person can act on, and an
 * item this panel has no words for is shown verbatim. Pure apart from reading the current language.
 */
import type { ControlRefusal } from "./controlState.js";
import i18n, { errorEntry, fillEntry, refusalDetail, refusalText } from "./i18n.js";
import { codeAndDetail, explainBesideCode, explainCcloopCode, peerExitReason } from "./ccloopCodes.js";

const PLAN_REJECTED = "control-plan-rejected";
const PLAN_ITEMS = ["target-repo-mismatch", "missing-goal", "missing-success-conditions", "duplicate-success-condition", "plan-changed-since-registration"];
const TASK_ITEMS = ["missing-target-version", "duplicate-dependency", "dangling-dependency", "contract-json", "contract-shape", "contract-canonical"];

/** The current language's planItem entry for a key built at run time, with its placeholders filled. */
function itemLine(key: string, values: Record<string, string> = {}): string {
  return String((i18n.t as (k: string, o?: object) => unknown)(`refusal.planItem.${key}`, values));
}

/** One item of a refused plan as a line (spec §2.2(b)'s table); anything else verbatim. */
export function planItemText(item: string): string {
  if (PLAN_ITEMS.includes(item)) return itemLine(item);
  const cut = item.indexOf(":");
  if (cut <= 0) return item;
  const kind = item.slice(0, cut);
  const rest = item.slice(cut + 1);
  if (TASK_ITEMS.includes(kind)) return itemLine(kind, { task: rest });
  const split = rest.indexOf(": ");
  if (kind === "malformed" && split > 0) return itemLine(kind, { path: rest.slice(0, split), msg: rest.slice(split + 2) });
  return item;
}

/** A refusal's explanation, and for a refused plan its problems one per line (empty for every other refusal). */
export function explainRefusal(refusal: ControlRefusal): { text: string; items: string[] } {
  // ccloop error codes spec (2026-10-15) §4.6: a ccloop failure is explained by ccloop's own code.
  if (refusal.code === "ccloop-failed") { const { code, detail } = codeAndDetail(refusalDetail(refusal)); return { text: explainCcloopCode(code, detail), items: [] }; }
  if (refusal.code === "run-usage-not-settleable") {
    const detail = refusalDetail(refusal);
    if (detail === "quote-stale") return { text: i18n.t("chargeRetry.quoteStale"), items: [] };
    if (detail === "quote-required") return { text: i18n.t("chargeRetry.quoteRequired"), items: [] };
  }
  const detail = refusal.code === PLAN_REJECTED ? refusalDetail(refusal) : "";
  if (detail === "") return { text: refusalText(refusal), items: [] };
  return { text: i18n.t("refusal.planRejected"), items: detail.split("\n").map(planItemText) };
}

/** ccloop error codes spec (2026-10-15) §4.6: prefixes whose detail is a peer exit, and the usage-unknown blocks that may carry a code. */
const PEER_PREFIXES = new Set(["control-peer-exit", "accept-refused"]);
const USAGE_UNKNOWN = new Set(["estimate-usage-unknown", "requirement-usage-unknown", "requirement-review-usage-unknown", "no-change-judge-usage-unknown", "quota-probe-usage-unknown"]);
/** A blocked run's reason explained by its prefix up to the first ':' (the rest is its detail); null when there are no words for it. */
export function explainRunReason(reason: string): string | null {
  const cut = reason.indexOf(":");
  const prefix = cut === -1 ? reason : reason.slice(0, cut), rest = cut === -1 ? "" : reason.slice(cut + 1);
  const entry = errorEntry(prefix);
  if (entry === undefined) return null;
  if (PEER_PREFIXES.has(prefix)) { const { code, detail } = peerExitReason(rest); return fillEntry(entry, { message: reason, status: "", detail: explainCcloopCode(code, detail) }); }
  // A refused `ccloop run --agents` (driverLanding.ts step R): ccloop's code alone, with no exit number before it.
  if (prefix === "reconcile-refused") { const { code, detail } = codeAndDetail(rest); return fillEntry(entry, { message: reason, status: "", detail: explainCcloopCode(code, detail) }); }
  if (USAGE_UNKNOWN.has(prefix) && rest !== "") {
    const words = explainBesideCode(rest), base = fillEntry(entry, { message: reason, status: "", detail: "" }); // the reason (with its code) is shown beside this
    return words === null ? base : `${base} ${words}`;
  }
  // Debug task plan Task 8: the reproduce-first check's reason in words (a reason this panel has no words for is shown as sent).
  if (prefix === "debug-repro") {
    const key = `debugRepro.${rest}`;
    return fillEntry(entry, { message: reason, status: "", detail: i18n.exists(key) ? String((i18n.t as (k: string) => unknown)(key)) : rest });
  }
  return fillEntry(entry, { message: reason, status: "", detail: rest });
}
