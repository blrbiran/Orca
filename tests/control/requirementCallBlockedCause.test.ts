import { describe, expect, it } from "vitest";
import { requirementHarness } from "./fixtures/requirementHarness.js";
import { loadScaledMs } from "../helpers/loadScale.js";

/**
 * #777 review fix: the review's bounded/sanitized failure cause must not alter clarify/split blocked runs (or the
 * facts their later settlement rebuilds). Their blocked drive.failureCause.detail stays exactly ccloop's saved text.
 */
const RAW_DETAIL = "provider error\n/private/fixture/prompt.json\tAPI_KEY=synthetic-credential-12345\u001b[31m tail";

describe("clarify and split blocked calls keep ccloop's raw failure detail (#777)", () => {
  it.each([{ purpose: "clarify" as const }, { purpose: "split" as const, startAt: "split" as const }])(
    "$purpose: the blocked run stores failureCause.detail byte-identical to the record",
    async ({ purpose, startAt }) => {
      const x = await requirementHarness({
        ...(startAt === undefined ? {} : { startAt }),
        answers: [{ purpose, output: null, outcome: "failed", tokens: null, errorCode: "codex-exit-error",
          recordExtra: { failureCause: { cause: "unknown", detail: RAW_DETAIL } } }],
      });
      try {
        await x.until(() => x.runs()[0]?.state === "blocked");
        const run = x.runs()[0];
        expect(run?.drive.blockedReason).toBe("requirement-usage-unknown:codex-exit-error");
        expect(run?.drive.failureCause).toEqual({ cause: "unknown", phase: null, retries: 0, detail: RAW_DETAIL });
        expect(Buffer.from(run!.drive.failureCause.detail, "utf8").equals(Buffer.from(RAW_DETAIL, "utf8"))).toBe(true);
      } finally { await x.dispose(); }
    },
    loadScaledMs(120_000),
  );
});
