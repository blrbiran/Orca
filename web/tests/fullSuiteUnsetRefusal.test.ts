/**
 * Tester #551: `requirement accept` and `group confirm` are refused `requirement-full-suite-unset` when the requirement names
 * a full suite no task runs and the project sets no full-suite command. The Web's Accept and Confirm buttons show a refusal
 * through refusalText, so the person reads which suite, the command that sets it, and the way on without it -- in either
 * language -- rather than the bare code.
 */
import { afterEach, describe, expect, it } from "vitest";
import i18n, { refusalText } from "../src/i18n.js";

afterEach(async () => { await i18n.changeLanguage("en"); });
const REFUSAL = { code: "requirement-full-suite-unset", message: "requirement-full-suite-unset:npm test", status: 422 };

describe("the requirement-full-suite-unset refusal (#551)", () => {
  it("names the suite, the command that sets it and --without-full-suite, in English and Chinese", async () => {
    await i18n.changeLanguage("en");
    const en = refusalText(REFUSAL);
    // mutation: drop the en entry -> the raw message "requirement-full-suite-unset:npm test", red
    expect(en).toContain("The requirement names a full suite (npm test)");
    expect(en).toContain("orca check set integration-check --command 'npm test' --as-person");
    expect(en).toContain("--without-full-suite");
    await i18n.changeLanguage("zh");
    const zh = refusalText(REFUSAL);
    // mutation: drop the zh entry -> the English text, red
    expect(zh).toContain("需求点名了全量测试（npm test）");
    expect(zh).toContain("orca check set integration-check --command 'npm test' --as-person");
    expect(zh).toContain("--without-full-suite");
  });
});
