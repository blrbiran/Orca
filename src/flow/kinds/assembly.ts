import { createKindRegistry, type KindRegistry } from "./registry.js";
import { CHECK_KIND } from "./check.js";
import { CLARIFY_KIND } from "./clarify.js";
import { DRAFT_KIND } from "./draft.js";
import { REVIEW_KIND } from "./review.js";
import { ASK_KIND } from "./ask.js";
import { WORK_KIND } from "./work.js";

/** The phase-1 kinds; a fresh registry per call. */
export function builtinKinds(): KindRegistry {
  const registry = createKindRegistry();
  for (const kind of [CLARIFY_KIND, DRAFT_KIND, WORK_KIND, CHECK_KIND, REVIEW_KIND, ASK_KIND]) registry.register(kind);
  return registry;
}
