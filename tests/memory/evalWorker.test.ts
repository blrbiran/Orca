import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { produceMemoryBundle } from "../../src/memory/bundle.js";

const builder = fileURLToPath(new URL("../../scripts/build-orca-memory-evaluator.mjs", import.meta.url));
const goal = "synthetic task goal";
const projectKey = "github.com/acme/synthetic";
const row = (id: number, scope = "project", project_key: string | null = projectKey, pinned = 0) => ({
  id, scope, project_key, type: "rule", content: `${scope} memory`, pinned,
  source: "user_explicit", trust_score: 0.5, tags: null, created_at: 1, updated_at: 1,
});
const exportBytes = (version: string, ...memories: Array<Omit<ReturnType<typeof row>, "tags"> & { tags: string | null }>) => Buffer.from(JSON.stringify({
  version, project_key: projectKey, exported_at: 1, memories,
}) + "\n");
const stdout = (bytes: Buffer) => ({ kind: "stdout", base64: bytes.toString("base64") });
const request = (id: number, ranked: boolean, bytes: Buffer, taskGoal = ranked ? goal : undefined) => ({
  id, ranked, ...(taskGoal === undefined ? {} : { goal: taskGoal }), export: stdout(bytes),
});
const frame = (input: unknown) => JSON.stringify(input) + "\n";
const none = (id: number, reason: string) => ({ id, state: "none", ids: [], tokens: 0, bytes: 0, reason });
const error = (id: number, reason: string) => ({ id, state: "error", ids: [], tokens: 0, bytes: 0, reason });

let root: string;
let artifact: string;
let build: ReturnType<typeof buildArtifact>;
function buildArtifact(output: string) {
  return spawnSync(process.execPath, [builder, output], { cwd: root, encoding: "utf8" });
}
beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "orca-consumer-worker-"));
  artifact = join(root, "evaluator.mjs");
  build = buildArtifact(artifact);
});
afterAll(() => { if (root) rmSync(root, { recursive: true, force: true }); });

function worker(input: string | Buffer) {
  expect(build.status, build.stderr).toBe(0);
  return spawnSync(process.execPath, [artifact], { cwd: root, env: {}, input, encoding: "utf8", timeout: 10_000 });
}
function replay(...inputs: unknown[]): unknown[] {
  const result = worker(inputs.map(frame).join(""));
  expect(result.error).toBeUndefined();
  expect(result.status, result.stderr).toBe(0);
  expect(result.stderr).toBe("");
  const [boot, ...answers] = result.stdout.trimEnd().split("\n").map((line) => JSON.parse(line));
  expect(boot).toEqual({ schema: "orca-memory-evaluator-v1", revision: expect.stringMatching(/\S/) });
  return answers;
}

async function produce(bytes: Buffer, ranked: boolean, taskGoal = ranked ? goal : undefined) {
  const cwd = mkdtempSync(join(root, "producer-"));
  const ccmemBin = join(cwd, "ccmem.mjs");
  writeFileSync(join(cwd, "stdout.bin"), bytes, { mode: 0o600 });
  writeFileSync(ccmemBin, `#!/usr/bin/env node
import { readFileSync } from "node:fs";
if (JSON.stringify(process.argv.slice(2)) !== ${JSON.stringify(JSON.stringify([
    "export", "--json", "--current-for-run", ...(ranked ? ["--query-stdin"] : []),
  ]))}) process.exit(64);
${ranked ? `if (readFileSync(0, "utf8") !== ${JSON.stringify(taskGoal)}) process.exit(65);` : ""}
process.stdout.write(readFileSync("stdout.bin"));
`, { mode: 0o700 });
  return produceMemoryBundle({ ccmemBin, cwd, taskGoal,
    env: { PATH: process.env.PATH, ORCA_CCMEM_TASK_RECALL: ranked ? "1" : "0" } });
}

describe("the standalone Orca memory evaluator", () => {
  it("delivers the real project bundle while dropping a pinned global row", async () => {
    // Removing the project-only filter would add ID 12 and change the delivered text and counts.
    const bytes = exportBytes("orca-run-memory-v1", row(11), row(12, "global", null, 1));
    const produced = await produce(bytes, false);
    expect(produced.bundle?.text).toBe("## ccmem context\n- (rule) project memory\n");
    expect(produced.bundle?.sha256).toBe("6a9018a135fe2c13e312081ed7cb751ec279c336e01ccd6c14294fbddf1d578b");
    expect(replay(request(1, false, bytes))).toEqual([{ id: 1, state: "delivered", ids: [11], tokens: 11, bytes: 41 }]);
  });

  it("keeps the default tie order, project corrections and shorter candidates after a long row", async () => {
    const bytes = exportBytes("orca-run-memory-v1",
      { ...row(10), content: "second" },
      { ...row(2, "project", projectKey, 1), content: "z".repeat(5000) },
      { ...row(8), content: "ordinary", tags: '["retrieval_only"]' },
      { ...row(9), content: "first", tags: '["retrieval_only","orca-correction"]' });
    const expected = "## ccmem context\n- (rule) first\n- (rule) second\n";
    expect((await produce(bytes, false)).bundle).toMatchObject({ ids: [9, 10], text: expected });
    expect(replay(request(1, false, bytes))).toEqual([{ id: 1, state: "delivered", ids: [9, 10], tokens: 12, bytes: 48 }]);
  });

  it("preserves the ranked order the CLI supplied", async () => {
    // Sorting after ranked parsing would put the second, pinned row first.
    const bytes = exportBytes("orca-task-memory-v1", row(31), row(32, "project", projectKey, 1));
    expect((await produce(bytes, true)).bundle?.ids).toEqual([31, 32]);
    expect(replay(request(1, true, bytes))).toEqual([{ id: 1, state: "delivered", ids: [31, 32], tokens: 17, bytes: 65 }]);
  });

  it("distinguishes empty, unsupported, invalid and foreign ranked answers", async () => {
    // Treating all parser refusals as transport failures would erase their public reason codes.
    const empty = exportBytes("orca-task-memory-v1");
    const unsupported = exportBytes("orca-run-memory-v1");
    const invalid = Buffer.from("not JSON\n");
    const foreign = exportBytes("orca-task-memory-v1", row(4, "project", "foreign"));
    expect(await produce(empty, true)).toEqual({ bundle: null, none: "none-selected" });
    expect(await produce(unsupported, true)).toEqual({ bundle: null, error: "ccmem-failed:ccmem-task-export-unsupported" });
    expect(await produce(invalid, true)).toEqual({ bundle: null, error: "ccmem-failed:ccmem-task-export-invalid" });
    expect(await produce(foreign, true)).toEqual({ bundle: null, error: "ccmem-failed:ccmem-task-export-invalid" });
    expect(replay(request(2, true, empty), request(4, true, unsupported), request(5, true, invalid), request(6, true, foreign))).toEqual([
      none(2, "none-selected"), error(4, "ccmem-failed:ccmem-task-export-unsupported"),
      error(5, "ccmem-failed:ccmem-task-export-invalid"), error(6, "ccmem-failed:ccmem-task-export-invalid"),
    ]);
  });

  it("distinguishes an empty default export from unavailable transport", async () => {
    const bytes = exportBytes("orca-run-memory-v1");
    expect(await produce(bytes, false)).toEqual({ bundle: null, none: "no-project-memory" });
    expect(replay(request(1, false, bytes), { id: 2, ranked: false, export: { kind: "unavailable" } },
      { id: 3, ranked: true, goal, export: { kind: "unavailable" } })).toEqual([
      none(1, "no-project-memory"), error(2, "ccmem-failed:ccmem-memory-unavailable"),
      error(3, "ccmem-failed:ccmem-task-memory-unavailable"),
    ]);
  });

  it("counts the producer's final LF before ranked parsing", async () => {
    // Trimming or JSON reserialization would turn the over-limit answer into a successful empty selection.
    const cap = 512 * 1024;
    const json = exportBytes("orca-task-memory-v1").subarray(0, -1);
    const exact = Buffer.concat([json, Buffer.alloc(cap - json.length - 1, 0x20), Buffer.from("\n")]);
    const over = Buffer.concat([json, Buffer.alloc(cap - json.length, 0x20), Buffer.from("\n")]);
    expect(await produce(exact, true)).toEqual({ bundle: null, none: "none-selected" });
    expect(await produce(over, true)).toEqual({ bundle: null, error: "ccmem-failed:ccmem-task-memory-unavailable" });
    expect(replay(request(1, true, exact), request(2, true, over))).toEqual([
      none(1, "none-selected"), error(2, "ccmem-failed:ccmem-task-memory-unavailable"),
    ]);
  });

  it.each([["blank", " \t"], ["NUL", "x\0y"], ["too many UTF-8 bytes", "中".repeat(5462)]])(
    "refuses a ranked goal with %s before interpreting stdout", async (_name, taskGoal) => {
      const bytes = exportBytes("orca-task-memory-v1");
      const reason = "ccmem-failed:ccmem-task-query-invalid";
      expect(await produce(bytes, true, taskGoal)).toEqual({ bundle: null, error: reason });
      expect(replay(request(1, true, bytes, taskGoal), { id: 2, ranked: true, export: stdout(bytes) })).toEqual([
        error(1, reason), error(2, reason),
      ]);
    });

  it("refuses invalid default project wire with the existing ccmem code", async () => {
    const bytes = exportBytes("orca-run-memory-v1", row(4, "project", "foreign"));
    expect(await produce(bytes, false)).toEqual({ bundle: null, error: "ccmem-failed:ccmem-output-invalid" });
    expect(replay(request(1, false, bytes))).toEqual([error(1, "ccmem-failed:ccmem-output-invalid")]);
  });

  it.each<[string, () => string | Buffer]>([
    ["non-JSON", () => "synthetic diagnostic canary\n"],
    ["invalid UTF-8", () => Buffer.concat([
      Buffer.from('{"id":1,"ranked":true,"goal":"'), Buffer.from([0xff]), Buffer.from('","export":{"kind":"unavailable"}}\n'),
    ])],
    ["missing LF", () => JSON.stringify({ id: 1, ranked: false, export: { kind: "unavailable" } })],
    ["invalid base64", () => frame({ id: 1, ranked: false, export: { kind: "stdout", base64: "Y?I=" } })],
    ["noncanonical base64", () => frame({ id: 1, ranked: false, export: { kind: "stdout", base64: "YR==" } })],
    ["wrong field type", () => frame({ id: 1, ranked: true, goal: 7, export: { kind: "unavailable" } })],
    ["unknown export field", () => frame({ id: 1, ranked: false, export: { kind: "unavailable", extra: 7 } })],
    ["fractional ID", () => frame({ id: 1.5, ranked: false, export: { kind: "unavailable" } })],
    ["oversized ranked frame", () => frame(request(1, true, Buffer.alloc(700 * 1024)))],
  ])("rejects %s without a result or input diagnostics", (_name, input) => {
    const result = worker(input());
    expect(result.error).toBeUndefined();
    expect(result.status).toBe(1);
    expect(result.stderr).toBe("invalid Orca memory evaluator request\n");
    expect(result.stdout.trimEnd().split("\n")).toHaveLength(1);
  });

  it.each([1, 0])("rejects repeated or decreasing request ID %d", (id) => {
    const bytes = exportBytes("orca-run-memory-v1");
    const result = worker(frame(request(1, false, bytes)) + frame(request(id, false, bytes)));
    expect(result.error).toBeUndefined();
    expect(result.status).toBe(1);
    expect(result.stderr).toBe("invalid Orca memory evaluator request\n");
    const [, ...answers] = result.stdout.trimEnd().split("\n");
    expect(answers.map((line) => JSON.parse(line))).toEqual([none(1, "no-project-memory")]);
  });

  it("requires a fresh absolute .mjs destination and keeps an existing artifact intact", () => {
    expect(build.status, build.stderr).toBe(0);
    const before = readFileSync(artifact);
    expect(buildArtifact(artifact).status).toBe(1);
    expect(buildArtifact("relative.mjs").status).toBe(1);
    expect(buildArtifact(join(root, "wrong-extension.js")).status).toBe(1);
    expect(readFileSync(artifact)).toEqual(before);
  });
});
