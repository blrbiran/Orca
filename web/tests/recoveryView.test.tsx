import { expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import "../src/i18n.js";
import { RecoveryView } from "../src/RecoveryView.js";
import type { RecoveryViewV1 } from "../src/controlTypes.js";

const base: RecoveryViewV1 = { schema: "orca-control-recovery-v1", epoch: "e", dispatchBlocked: false, blockers: [] };

// Group dead-ends spec 2026-12-23 D1: an unwritten publication leaves dispatch open; the page must not say there is nothing.
it("lists an obligation that does not block dispatch", () => {
  expect(renderToStaticMarkup(<RecoveryView recovery={base} group={null} />)).toContain("No recovery blockers.");
  const html = renderToStaticMarkup(<RecoveryView recovery={{ ...base, dispatchObligations: [{ groupId: "g", runId: null, reason: "publication-unresolved" }] }} group={null} />);
  expect(html).toContain("publication-unresolved");
  expect(html).not.toContain("No recovery blockers.");
  expect(html).not.toContain("dispatch blocked");
});
