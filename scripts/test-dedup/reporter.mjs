// Vitest reporter of the test dedup tool (spec 2026-12-09 §4.3): per file and per case, the state and the error kinds,
// written as JSON to ORCA_TEST_DEDUP_REPORT. Copied into the clone with the probe; imports nothing.
import { writeFileSync } from "node:fs";
import { relative } from "node:path";

const errorsOf = (list) => (list ?? []).map((e) => ({ name: String(e?.name ?? "Error"), message: String(e?.message ?? "").slice(0, 400) }));

export default class TestDedupReporter {
  onInit(vitest) { this.root = vitest.config.root; }
  onTestRunEnd(testModules, unhandledErrors) {
    const modules = testModules.map((mod) => ({
      file: relative(this.root, mod.moduleId),
      state: mod.state(),
      errors: errorsOf(mod.errors()),
      durationMs: mod.diagnostic().duration,
      cases: [...mod.children.allTests()].map((tc) => {
        const result = tc.result();
        return { id: tc.id, name: tc.fullName, state: result.state, errors: errorsOf(result.errors), durationMs: tc.diagnostic()?.duration ?? 0 };
      }),
    }));
    writeFileSync(process.env.ORCA_TEST_DEDUP_REPORT, JSON.stringify({ modules, unhandled: errorsOf(unhandledErrors) }), { mode: 0o600 });
  }
}
