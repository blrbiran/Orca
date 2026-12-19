import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { readStartEnvelope, stepA1, stepA2, stepB, stepC } from "../../src/control/executionDriver.js";
import { driverHarness } from "./fixtures/driverHarness.js";
import { readRunEntry } from "../../src/panel/controlViews.js";
import { runMemoryLine } from "../../src/memory/memoryState.js";
import { loop } from "./fixtures/taskLoop.js";

/**
 * Memory in runs spec 2026-11-20 §3–§4: A2 produces one bundle from ccmem and freezes it into the envelope; a ccmem
 * failure is recorded on the drive and never stops the dispatch; collect's echo is kept as the dispatch proof. Every
 * path here is a temp ccmem script (Rule 17); nothing reads the person's ccmem.
 */
const roots: string[] = [];
afterAll(() => { for (const root of roots) rmSync(root, { recursive: true, force: true }); });

function fakeCcmem(source: string): string {
  const root = mkdtempSync(join(tmpdir(), "orca-memory-envelope-"));
  roots.push(root);
  const bin = join(root, "ccmem.mjs");
  writeFileSync(bin, `#!/usr/bin/env node\n${source}\n`);
  chmodSync(bin, 0o755);
  return bin;
}

// Ruling (session fe392bdd): the mock follows the qualified read contract; envelope assertions are unchanged.
const exportOne = fakeCcmem(`
if (JSON.stringify(process.argv.slice(2)) !== '["export","--json","--current-for-run"]') process.exit(64);
process.stdout.write(JSON.stringify({ version: "orca-run-memory-v1", project_key: "github.com/acme/x", exported_at: 1, memories: [{
  id: 42, scope: "project", project_key: "github.com/acme/x", type: "rule",
  content: "run with the project's conventions", pinned: 0, source: "user_explicit", trust_score: 0.9,
  tags: null, created_at: 1, updated_at: 1
}] }));
`);
const failing = fakeCcmem("process.stderr.write('nope'); process.exit(3);");

const exportGlobalOnly = fakeCcmem(`
process.stdout.write(JSON.stringify({ version: "orca-run-memory-v1", project_key: "github.com/acme/x", exported_at: 1, memories: [{
  id: 7, scope: "global", project_key: null, type: "rule", content: "reply in Chinese", pinned: 1, source: "user_explicit",
  trust_score: 1, tags: null, created_at: 1, updated_at: 1
}] }));
`);

async function prepared(memoryBin: string | null, memoryFeature = true) {
  const t = await driverHarness([{ taskId: "a" }], memoryFeature ? { memory: true } : {});
  if (memoryBin !== null) t.deps.memory = { ccmemBin: memoryBin, env: process.env };
  const runId = await t.claim();
  expect(stepA1(t.deps, runId)).toBe(true);
  expect(await stepA2(t.deps, runId)).toBe(true);
  return { t, runId };
}

it("sends the confirmed goal only on stdin and freezes the ranked answer at A2", async () => {
  const bin = fakeCcmem(`
import { readFileSync } from 'node:fs';
if (JSON.stringify(process.argv.slice(2)) !== '["export","--json","--current-for-run","--query-stdin"]') process.exit(64);
const goal = readFileSync(0,'utf8');
const id = { 'write amber': 43, 'write cobalt': 61 }[goal];
if (!id || Object.values(process.env).includes(goal)) process.exit(65);
process.stdout.write(JSON.stringify({version:'orca-task-memory-v1',project_key:'github.com/acme/x',exported_at:1,
  memories:[{id,scope:'project',project_key:'github.com/acme/x',type:'rule',content:'specific to '+goal,pinned:0,source:'user_explicit',trust_score:0.9,tags:null,created_at:1,updated_at:1}]}));
`);
  for (const [taskId,id] of [["amber",43],["cobalt",61]] as const) {
    const t=await driverHarness([{taskId,loop:loop(taskId)}],{memory:true});
    try {
      t.deps.memory={ccmemBin:bin,env:{...process.env,ORCA_CCMEM_TASK_RECALL:"1"}};
      const runId=await t.claim();
      expect(stepA1(t.deps,runId)).toBe(true);
      expect(await stepA2(t.deps,runId)).toBe(true);
      const {work}=readStartEnvelope(t.h.store,t.body(runId));
      if(work.kind!=="loop")throw new Error("loop work expected");
      expect(work.memory?.ids).toEqual([id]);
      expect(work.memory?.text).toContain(`specific to write ${taskId}`);
    } finally { await t.h.dispose(); }
  }
});

describe("the run's memory bundle in the envelope (#417/#418)", () => {
  it("freezes the bundle, records it, and keeps collect's echo as the dispatch proof", async () => {
    const { t, runId } = await prepared(exportOne);
    try {
      const envelope = readStartEnvelope(t.h.store, t.body(runId));
      if (envelope.work.kind !== "loop") throw new Error("loop work expected");
      // mutation (send `memory: null`) -> the envelope body carries a null key, red on this and the absent case.
      expect(envelope.work.memory?.ids).toEqual([42]);
      expect(envelope.work.memory?.text).toContain("run with the project's conventions");
      expect(t.body(runId).drive.memory).toEqual({ sha256: envelope.work.memory!.sha256, ids: [42], tokens: envelope.work.memory!.tokens });
      expect(await stepB(t.deps, runId)).toBe(true);
      expect(await stepC(t.deps, runId)).toBe(true);
      // mutation (drop noteMemoryReport) -> memoryReport is absent, red.
      expect(t.body(runId).drive.memoryReport).toEqual({ sha256: envelope.work.memory!.sha256, ids: [42], tokens: envelope.work.memory!.tokens });
    } finally { await t.h.dispose(); }
  });

  it("records a ccmem failure and dispatches without memory", async () => {
    const { t, runId } = await prepared(failing);
    try {
      const envelope = readStartEnvelope(t.h.store, t.body(runId));
      if (envelope.work.kind !== "loop") throw new Error("loop work expected");
      expect(envelope.work.memory).toBeUndefined();
      // mutation (throw from produceMemoryBundle) -> A2 does not complete, red.
      expect(t.body(runId).drive.memory).toEqual({ error: expect.stringMatching(/^ccmem-failed:/) });
    } finally { await t.h.dispose(); }
  });

  it("keeps the envelope byte-identical when no ccmem is configured", async () => {
    const { t, runId } = await prepared(null);
    try {
      const envelope = readStartEnvelope(t.h.store, t.body(runId));
      if (envelope.work.kind !== "loop") throw new Error("loop work expected");
      // mutation (emit `memory: null` unconditionally) -> this key exists, red.
      expect("memory" in envelope.work).toBe(false);
      // #748: the record says why (absent now means only "prepared by an older Orca").
      // mutation (map no ccmem to undefined again) -> absent, red.
      expect(t.body(runId).drive.memory).toEqual({ none: "not-configured" });
    } finally { await t.h.dispose(); }
  });
});

// #748 (spec 2026-12-19-run-memory-state-design.md rev2): every task run records its memory state; the envelope never
// carries an empty bundle or a reason.
describe("a task run's memory state (#748)", () => {
  it("records no-project-memory when ccmem answers only global rows, sends nothing, and run show says why", async () => {
    const { t, runId } = await prepared(exportGlobalOnly);
    try {
      const envelope = readStartEnvelope(t.h.store, t.body(runId));
      if (envelope.work.kind !== "loop") throw new Error("loop work expected");
      // mutation (send an empty bundle) -> the key exists, red.
      expect("memory" in envelope.work).toBe(false);
      // mutation (record undefined for an empty selection, the pre-#748 code) -> absent, red.
      expect(t.body(runId).drive.memory).toEqual({ none: "no-project-memory" });
      const view = readRunEntry(t.h.store, "e", runId).run as { memory?: Parameters<typeof runMemoryLine>[0] };
      expect(runMemoryLine(view.memory!)).toBe("memory: none (no-project-memory: ccmem has no memory for this project yet)");
    } finally { await t.h.dispose(); }
  });

  it("records agent-unsupported when ccmem is configured but ccloop does not advertise memory", async () => {
    const { t, runId } = await prepared(exportOne, false);
    try {
      const envelope = readStartEnvelope(t.h.store, t.body(runId));
      if (envelope.work.kind !== "loop") throw new Error("loop work expected");
      expect("memory" in envelope.work).toBe(false);
      // mutation (skip the features check) -> a bundle is attached, red.
      expect(t.body(runId).drive.memory).toEqual({ none: "agent-unsupported" });
    } finally { await t.h.dispose(); }
  });

  it("states an attached bundle as pending until ccloop echoes it, then confirmed", async () => {
    const { t, runId } = await prepared(exportOne);
    try {
      const memory = () => (readRunEntry(t.h.store, "e", runId).run as { memory?: unknown }).memory;
      expect(memory()).toEqual({ attached: { ids: [42], tokens: expect.any(Number) }, confirmation: "pending" });
      expect(await stepB(t.deps, runId)).toBe(true);
      expect(await stepC(t.deps, runId)).toBe(true);
      // mutation (never read memoryReport) -> stays pending/not-confirmed, red.
      expect(memory()).toEqual({ attached: { ids: [42], tokens: expect.any(Number) }, confirmation: "confirmed" });
    } finally { await t.h.dispose(); }
  });
});

describe("runMemoryLine", () => {
  it("words every state once", () => {
    // Tester #751: a run frozen before #700 carried global rows; the record keeps no scope, so the words claim none.
    // Mutation: keep "project" in the attached line -> red.
    expect(runMemoryLine({ attached: { ids: [4, 9], tokens: 350 }, confirmation: "confirmed" })).toBe("memory: 2 memories attached (ids 4, 9; 350 tokens)");
    expect(runMemoryLine({ attached: { ids: [4], tokens: 20 }, confirmation: "not-confirmed" })).toBe("memory: 1 memory attached (ids 4; 20 tokens, ccloop never confirmed it)");
    expect(runMemoryLine({ none: "none-selected" })).toBe("memory: none (none-selected: this project's memory has none that fits this run)");
    expect(runMemoryLine({ error: "too-large" })).toBe("memory: failed (too-large)");
  });
});