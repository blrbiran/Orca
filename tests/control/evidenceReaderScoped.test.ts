import { chmod, copyFile, mkdtemp, readFile, realpath, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createAdmissionGate, type AdmissionGate } from "../../src/control/admissionGate.js";
import { createCcloopExecutionPort, peerErrorCode } from "../../src/control/ccloopPort.js";
import { EVIDENCE_READER_ITEM_BYTES, startEvidenceReaderSession } from "../../src/control/evidenceReaderClient.js";
import type { ExecutionPort, StartEnvelope } from "../../src/control/executionPort.js";
import type { ArtifactRef } from "../../src/control/types.js";
import { collectInto } from "../../src/control/executionDriver.js";
import { assembleControlRuntime } from "../../src/panel/controlAssembly.js";
import { resolveControlOptions } from "../../src/panel/controlOptions.js";
import { driverHarness } from "./fixtures/driverHarness.js";

/**
 * #644 S14-2: one ccloop process reads one report's ordered evidence (protocol 1). These criteria drive the real port
 * against a real child process; every failure shape on the client side (fragment, cap, timeout, refusal) is observed.
 *
 * Correction (2026-12-27, session bb37f3c7; the person approved it in chat): this is how every ordinary collect reads
 * two or more members. The opt-in, the capability probe, the build registration and the local slot limit are gone, and
 * the criteria that held them went with them.
 */
const EVIDENCE = "evidence";
const HASH = createHash("sha256").update(EVIDENCE).digest("hex");
const refOf = (index: number): ArtifactRef => ({ artifactId: `evidence-${index}`, hash: HASH });

const ports: ExecutionPort[] = [];
afterEach(async () => {
  await Promise.all(ports.splice(0).map((port) => port.closeEvidenceReaders?.()));
});

interface PortOptions {
  admissionGate?: AdmissionGate;
  timeoutMs?: number;
  readerCloseTimeoutMs?: number;
  dispatchedPersonDir?: () => string | undefined;
}

async function fixture(extra: Record<string, unknown> = {}, options: PortOptions = {}) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "orca-reader-scoped-")));
  const binary = join(root, "fake;ccloop");
  await copyFile(resolve("tests/control/fixtures/fake-ccloop-control.mjs"), binary);
  await chmod(binary, 0o700);
  const record = join(root, "record.json"), table = join(root, "agents.json");
  await writeFile(table, JSON.stringify({ mode: "ok", record, ...extra }), { mode: 0o600 });
  const port = createCcloopExecutionPort({
    binary, agentsTablePath: table, timeoutMs: options.timeoutMs ?? 10_000,
    ...options,
  });
  ports.push(port);
  const envelope: StartEnvelope = {
    protocol: 3,
    claim: { groupId: "g", workItemId: "w", taskId: "t", runId: "r", generation: 1, graphVersion: 1, targetVersion: 1, commandId: "c", configHash: "a".repeat(64),
      agent: { agent: "codex", model: "fixture-model", contextWindow: "agent-default" },
      grant: { work: { tokens: 1, activeMs: 1, attempts: 1, sessions: 1 }, handoff: { tokens: 1, activeMs: 1, attempts: 0, sessions: 0 } }, ownerToken: "owner" },
    contractHash: "b".repeat(64), inputCheckpoint: null,
    work: { kind: "loop", contract: { objective: "ship", scope: { allowedPaths: ["src/**"] }, acceptance: { commands: ["true"] } }, targetRepo: root, base: "HEAD", sourceDir: root },
  };
  return { root, binary, table, record, port, envelope };
}

type Recorded = { argv: string[]; stdin: string; pid?: number };
const recorded = async (path: string): Promise<Recorded[]> =>
  (await readFile(path, "utf8")).trim().split("\n").filter((line) => line !== "").map((line) => JSON.parse(line) as Recorded);

const frames = (records: Recorded[]): Array<Record<string, unknown>> =>
  records.filter((entry) => entry.argv[1] === "evidence-reader").map((entry) => JSON.parse(entry.stdin) as Record<string, unknown>);

const collectRefs = (...indexes: number[]) => indexes.map(refOf);

async function waitForCommand(path: string, command: string) {
  let entry: Recorded | undefined;
  await expect.poll(async () => {
    entry = (await recorded(path)).find(({ argv }) => argv[1] === command);
    return entry !== undefined;
  }).toBe(true);
  return entry!;
}

async function collectWith(port: ExecutionPort, envelope: StartEnvelope, allowScoped = true) {
  return await port.collectWithEvidence!(envelope, 0, allowScoped);
}

describe("which reads stay one process each", () => {
  it("never opens a session for a stop or recovery collect", async () => {
    const h = await fixture({ collectRefs: collectRefs(0, 1), recordAll: true });
    const scope = await collectWith(h.port, h.envelope, false);
    expect((await scope.readEvidence(refOf(0))).toString()).toBe(EVIDENCE);
    expect((await scope.readEvidence(refOf(1))).toString()).toBe(EVIDENCE);
    await scope.close?.();
    const observed = await recorded(h.record);
    expect(observed.some((entry) => entry.argv[1] === "evidence-reader")).toBe(false);
    expect(observed.filter((entry) => entry.argv[1] === "read-evidence")).toHaveLength(2);
  });
});

describe("an ordinary collect reads one ordered report in one process", () => {
  it("asks once whether the build can, opens one session, reads in order and closes", async () => {
    const h = await fixture({ collectRefs: collectRefs(0, 1), recordAll: true });
    const scope = await collectWith(h.port, h.envelope);
    expect((await scope.readEvidence(refOf(0))).toString()).toBe(EVIDENCE);
    expect((await scope.readEvidence(refOf(1))).toString()).toBe(EVIDENCE);
    await scope.close?.();
    const observed = await recorded(h.record);
    expect(observed.map((entry) => entry.argv[1])).toEqual(["collect", "evidence-reader-capability", "evidence-reader", "evidence-reader", "evidence-reader", "evidence-reader"]);
    expect(frames(observed)).toEqual([
      { type: "open", protocol: 1, input: h.envelope, refs: [refOf(0), refOf(1)] },
      { type: "read", ordinal: 0 },
      { type: "read", ordinal: 1 },
      { type: "close" },
    ]);
    expect(observed.some((entry) => entry.argv[1] === "read-evidence")).toBe(false);
  });

  it("asks a build once, whatever the number of reports", async () => {
    const h = await fixture({ collectRefs: collectRefs(0, 1), recordAll: true });
    const scopes = await Promise.all([collectWith(h.port, h.envelope), collectWith(h.port, h.envelope)]);
    await Promise.all(scopes.map((scope) => scope.readEvidence(refOf(0))));
    await Promise.all(scopes.map((scope) => scope.close?.()));
    const observed = await recorded(h.record);
    expect(observed.filter(({ argv }) => argv[1] === "evidence-reader-capability")).toHaveLength(1);
    expect(frames(observed).filter(({ type }) => type === "open")).toHaveLength(2);
  });

  // ORCA_CCLOOP_BIN may name an older ccloop, and a ccloop built outside git names no commit, which the reader requires.
  it.each(["control-command-invalid", "control-evidence-reader-build-invalid"])("reads one process per member from a build that answers %s", async (readerUnsupported) => {
    const h = await fixture({ collectRefs: collectRefs(0, 1), recordAll: true, readerUnsupported });
    for (let round = 0; round < 2; round += 1) {
      const scope = await collectWith(h.port, h.envelope);
      for (const ref of collectRefs(0, 1)) expect((await scope.readEvidence(ref)).toString()).toBe(EVIDENCE);
      await scope.close?.();
    }
    expect((await recorded(h.record)).map(({ argv }) => argv[1])).toEqual(["collect", "evidence-reader-capability", "read-evidence", "read-evidence", "collect", "read-evidence", "read-evidence"]);
  });

  it("asks again after a question that got no usable answer", async () => {
    const h = await fixture({ collectRefs: collectRefs(0, 1), recordAll: true, readerUnsupported: "something-else" });
    for (let round = 0; round < 2; round += 1) {
      const scope = await collectWith(h.port, h.envelope);
      await expect(scope.readEvidence(refOf(0))).rejects.toMatchObject({ code: "control-peer-exit", detail: "1:something-else" });
    }
    expect((await recorded(h.record)).map(({ argv }) => argv[1])).toEqual(["collect", "evidence-reader-capability", "collect", "evidence-reader-capability"]);
  });

  it("reports each ordinal once and never asks past a refusal", async () => {
    const h = await fixture({ collectRefs: collectRefs(0, 1, 2), recordAll: true, readerRefuseAt: 1 });
    const scope = await collectWith(h.port, h.envelope);
    expect((await scope.readEvidence(refOf(0))).toString()).toBe(EVIDENCE);
    const refused = await scope.readEvidence(refOf(1)).then(() => null, (error: unknown) => error);
    expect(refused).toMatchObject({ code: "control-peer-exit", detail: "2:control-evidence-hash-mismatch" });
    expect(peerErrorCode(refused)).toBe("control-evidence-hash-mismatch");
    await scope.close?.();
    const observed = await recorded(h.record);
    expect(frames(observed)).toEqual([
      { type: "open", protocol: 1, input: h.envelope, refs: [refOf(0), refOf(1), refOf(2)] },
      { type: "read", ordinal: 0 },
      { type: "read", ordinal: 1 },
      { type: "close" },
    ]);
  });

  it("cuts a nine-member report at eight and reads the one-member remainder with the unary path", async () => {
    const refs = collectRefs(...Array.from({ length: 9 }, (_, index) => index));
    const h = await fixture({ collectRefs: refs, recordAll: true });
    const scope = await collectWith(h.port, h.envelope);
    for (const ref of refs) expect((await scope.readEvidence(ref)).toString()).toBe(EVIDENCE);
    await scope.close?.();
    const observed = await recorded(h.record);
    expect(frames(observed).filter((frame) => frame.type === "open")).toEqual([
      { type: "open", protocol: 1, input: h.envelope, refs: refs.slice(0, 8) },
    ]);
    expect(frames(observed).filter((frame) => frame.type === "read").map((frame) => frame.ordinal)).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    const unary = observed.filter((entry) => entry.argv[1] === "read-evidence");
    expect(unary).toHaveLength(1);
    expect(JSON.parse(unary[0]!.stdin)).toEqual({ input: h.envelope, ref: refs[8] });
  });

  it("uses the original unary path when the envelope cannot fit the handshake frame", async () => {
    const h = await fixture({ collectRefs: collectRefs(0, 1), recordAll: true });
    (h.envelope.work as { contract: unknown }).contract = { objective: "ship", padding: "x".repeat(200 * 1024) };
    const scope = await collectWith(h.port, h.envelope);
    expect((await scope.readEvidence(refOf(0))).toString()).toBe(EVIDENCE);
    expect((await scope.readEvidence(refOf(1))).toString()).toBe(EVIDENCE);
    await scope.close?.();
    const observed = await recorded(h.record);
    expect(observed.some((entry) => entry.argv[1] === "evidence-reader")).toBe(false);
    expect(observed.filter((entry) => entry.argv[1] === "read-evidence")).toHaveLength(2);
  });
});

describe("the scoped reader fails closed on frames and time", () => {
  it("releases the admission permit when the handshake fails", async () => {
    const gate = createAdmissionGate();
    const h = await fixture({ collectRefs: collectRefs(0, 1), readerReadyExtra: { extra: 1 } }, { admissionGate: gate });
    const scope = await collectWith(h.port, h.envelope);
    await expect(scope.readEvidence(refOf(0))).rejects.toMatchObject({ code: "control-response-invalid" });
    let drained = false;
    void gate.beginDrain().beforeWriterTransaction.then(() => { drained = true; });
    await Promise.resolve();
    expect(drained).toBe(true);
  });

  it("parses a fragmented item frame", async () => {
    const h = await fixture({ collectRefs: collectRefs(0, 1), recordAll: true, readerFragmented: true });
    const scope = await collectWith(h.port, h.envelope);
    expect((await scope.readEvidence(refOf(0))).toString()).toBe(EVIDENCE);
    expect((await scope.readEvidence(refOf(1))).toString()).toBe(EVIDENCE);
    await scope.close?.();
  });

  it("bounds an item frame before buffering it", async () => {
    const h = await fixture({ collectRefs: collectRefs(0, 1), readerPadItemBytes: EVIDENCE_READER_ITEM_BYTES + 1 });
    const scope = await collectWith(h.port, h.envelope);
    await expect(scope.readEvidence(refOf(0))).rejects.toMatchObject({ code: "control-response-too-large" });
    await expect(scope.close?.()).rejects.toMatchObject({ code: "control-response-too-large" });
  });

  it("bounds a refusal frame independently of the item frame", async () => {
    // The peer's own refusal cap is 128 KiB; a frame over it is refused locally rather than shown as a peer refusal.
    const h = await fixture({ collectRefs: collectRefs(0, 1), readerRefuseAt: 0, readerRefuseStderr: `${"x".repeat(129 * 1024)}\n` });
    const scope = await collectWith(h.port, h.envelope);
    await expect(scope.readEvidence(refOf(0))).rejects.toMatchObject({ code: "control-response-too-large" });
    await expect(scope.close?.()).rejects.toMatchObject({ code: "control-response-too-large" });
  });

  it("rejects an over-bound refusal before its LF arrives", async () => {
    const h = await fixture({ collectRefs: collectRefs(0, 1), readerRefuseAt: 0, readerStallRefusalAt: 0, readerRefuseStderr: `${"x".repeat(128 * 1024)}\n` }, { timeoutMs: 3_000 });
    const scope = await collectWith(h.port, h.envelope);
    await expect(scope.readEvidence(refOf(0))).rejects.toMatchObject({ code: "control-response-too-large" });
    await expect(scope.close?.()).rejects.toMatchObject({ code: "control-response-too-large" });
  });

  it("rejects a legacy result above 16 MiB even when its item frame fits", async () => {
    const h = await fixture({ collectRefs: collectRefs(0, 1), readerEncodedResultBytes: 16 * 1024 * 1024 + 1 });
    const scope = await collectWith(h.port, h.envelope);
    await expect(scope.readEvidence(refOf(0))).rejects.toMatchObject({ code: "control-response-too-large" });
    await scope.close?.();
  });

  it("does not send ordinal zero once its absolute deadline has expired", async () => {
    const h = await fixture({ recordAll: true });
    const { session, ready } = startEvidenceReaderSession({ binary: h.binary, agentsTablePath: h.table, env: process.env,
      timeoutMs: 1_000, open: { input: h.envelope, refs: collectRefs(0, 1) } });
    try {
      await ready();
      await new Promise((resolveDelay) => setTimeout(resolveDelay, 1_010));
      await expect(session.read(0)).rejects.toMatchObject({ code: "control-peer-timeout" });
      expect(frames(await recorded(h.record)).map(({ type }) => type)).toEqual(["open"]);
    } finally { await session.abort(); }
  });

  it("gives the first item the launch-and-handshake budget", async () => {
    const h = await fixture({ collectRefs: collectRefs(0, 1), readerOpenDelayMs: 9_000 }, { timeoutMs: 3_000 });
    const scope = await collectWith(h.port, h.envelope);
    await expect(scope.readEvidence(refOf(0))).rejects.toMatchObject({ code: "control-peer-timeout" });
    await scope.close?.();
  });

  it("gives later items their own request budget", async () => {
    const h = await fixture({ collectRefs: collectRefs(0, 1), readerSlowAt: 1, readerSlowMs: 9_000 }, { timeoutMs: 3_000 });
    const scope = await collectWith(h.port, h.envelope);
    expect((await scope.readEvidence(refOf(0))).toString()).toBe(EVIDENCE);
    await expect(scope.readEvidence(refOf(1))).rejects.toMatchObject({ code: "control-peer-timeout" });
    await expect(scope.close?.()).rejects.toMatchObject({ code: "control-peer-timeout" });
  });

  it("keeps an unexpected child exit as the item's failure, with no retry", async () => {
    const h = await fixture({ collectRefs: collectRefs(0, 1, 2), recordAll: true, readerExitAt: 1, readerExitCode: 1 });
    const scope = await collectWith(h.port, h.envelope);
    expect((await scope.readEvidence(refOf(0))).toString()).toBe(EVIDENCE);
    await expect(scope.readEvidence(refOf(1))).rejects.toMatchObject({ code: "control-peer-exit", detail: "1" });
    await expect(scope.close?.()).rejects.toMatchObject({ code: "control-peer-exit" });
    const observed = await recorded(h.record);
    expect(frames(observed).filter((frame) => frame.type === "read").map((frame) => frame.ordinal)).toEqual([0, 1]);
    expect(observed.some((entry) => entry.argv[1] === "read-evidence")).toBe(false);
  });

  it("retires the session and uses unary when the isolation context changes", async () => {
    let personDir: string | undefined = "person-a";
    const h = await fixture({ collectRefs: collectRefs(0, 1), recordAll: true }, { dispatchedPersonDir: () => personDir });
    const scope = await collectWith(h.port, h.envelope);
    expect((await scope.readEvidence(refOf(0))).toString()).toBe(EVIDENCE);
    personDir = "person-b";
    expect((await scope.readEvidence(refOf(1))).toString()).toBe(EVIDENCE);
    await scope.close?.();
    const observed = await recorded(h.record);
    expect(frames(observed).map((frame) => frame.type)).toEqual(["open", "read", "close"]);
    const unary = observed.filter((entry) => entry.argv[1] === "read-evidence");
    expect(unary).toHaveLength(1);
    expect(JSON.parse(unary[0]!.stdin).ref).toEqual(refOf(1));
  });

  it("rejects invalid UTF-8 in a reply instead of leaving the read unsettled", async () => {
    const h = await fixture({ collectRefs: collectRefs(0, 1), readerInvalidUtf8At: 0 });
    const scope = await collectWith(h.port, h.envelope);
    await expect(scope.readEvidence(refOf(0))).rejects.toMatchObject({ code: "control-response-invalid", detail: "evidence-reader-utf8" });
    await expect(scope.close?.()).rejects.toBeTruthy();
  });

  it("reassembles a multibyte character split across reply chunks", async () => {
    const h = await fixture({ collectRefs: collectRefs(0, 1), readerRefuseAt: 0, readerRefuseStderr: "中文\n", readerSplitMultibyte: true });
    const scope = await collectWith(h.port, h.envelope);
    await expect(scope.readEvidence(refOf(0))).rejects.toMatchObject({ code: "control-peer-exit", detail: "2:中文" });
    await scope.close?.();
  });

  it.each([
    ["a ready frame with an extra key", { readerReadyExtra: { extra: 1 } }],
    ["an item frame with an extra key", { readerItemExtra: { extra: 1 } }],
    ["a refused frame with an extra key", { readerRefuseAt: 0, readerRefusedExtra: { extra: 1 } }],
    ["an item frame carrying refusal fields", { readerItemExtra: { code: 2, stderr: "x\n" } }],
    ["a refused frame carrying a result", { readerRefuseAt: 0, readerRefusedExtra: { result: {} } }],
  ] as const)("refuses %s", async (_name, knob) => {
    const h = await fixture({ collectRefs: collectRefs(0, 1), ...knob });
    const scope = await collectWith(h.port, h.envelope);
    await expect(scope.readEvidence(refOf(0))).rejects.toMatchObject({ code: "control-response-invalid" });
    await scope.close?.();
  });

  it.each(["duplicate", "trailing"] as const)("surfaces %s bytes after an item through close", async (kind) => {
    const h = await fixture({ collectRefs: collectRefs(0, 1), ...(kind === "duplicate" ? { readerDuplicateAt: 0 } : { readerTrailingAt: 0 }) });
    const scope = await collectWith(h.port, h.envelope);
    expect((await scope.readEvidence(refOf(0))).toString()).toBe(EVIDENCE);
    await expect(scope.close?.()).rejects.toMatchObject({ code: "control-response-invalid" });
  });

  it("bounds stderr and never inflates the later readback", async () => {
    const h = await fixture({ collectRefs: collectRefs(0, 1), readerStderrAt: 0, readerStderrBytes: 24 * 1024 * 1024 + 1 });
    const scope = await collectWith(h.port, h.envelope);
    const concat = vi.spyOn(Buffer, "concat");
    try {
      await expect(scope.readEvidence(refOf(0))).rejects.toMatchObject({ code: "control-response-too-large" });
      await expect(scope.close?.()).rejects.toMatchObject({ code: "control-response-too-large" });
      const overBound = concat.mock.calls.some(([parts, size]) => (size ?? parts.reduce((total, part) => total + part.byteLength, 0)) > 24 * 1024 * 1024);
      expect(overBound).toBe(false);
    } finally { concat.mockRestore(); }
  });

  it("shares one absolute deadline between the handshake and ordinal 0", async () => {
    // 2 s open + 2 s item under a 3 s first budget: two full budgets would pass, one shared budget cannot. The collect and
    // the question before it have the same 3 s each, for one process start on a loaded machine.
    const h = await fixture({ collectRefs: collectRefs(0, 1), readerOpenDelayMs: 2_000, readerSlowAt: 0, readerSlowMs: 2_000 }, { timeoutMs: 3_000 });
    const scope = await collectWith(h.port, h.envelope);
    await expect(scope.readEvidence(refOf(0))).rejects.toMatchObject({ code: "control-peer-timeout" });
    await expect(scope.close?.()).rejects.toMatchObject({ code: "control-peer-timeout" });
  });

  it("reports an early child exit after an item as a close failure", async () => {
    const h = await fixture({ collectRefs: collectRefs(0, 1), readerExitAfterOrdinal: 0 });
    const scope = await collectWith(h.port, h.envelope);
    expect((await scope.readEvidence(refOf(0))).toString()).toBe(EVIDENCE);
    await expect(scope.close?.()).rejects.toMatchObject({ code: "control-peer-exit" });
  });

  it("reports a reap timeout after the closed ack as a close failure", async () => {
    // The child acks `closed`, then stays alive past the reap deadline.
    const h = await fixture({ collectRefs: collectRefs(0, 1), recordAll: true, readerCloseDelayMs: 2_000 }, { readerCloseTimeoutMs: 150 });
    const scope = await collectWith(h.port, h.envelope);
    expect((await scope.readEvidence(refOf(0))).toString()).toBe(EVIDENCE);
    await expect(scope.close?.()).rejects.toMatchObject({ code: "control-peer-timeout" });
    const observed = (await recorded(h.record)).filter(({ argv }) => argv[1] === "evidence-reader");
    expect(frames(observed).at(-1)).toEqual({ type: "close" });
    expect(() => process.kill(observed[0]!.pid!, 0)).toThrow(/ESRCH/);
  });
});

describe("the port's lifecycle boundary owns its reader children", () => {
  it("aborts a delayed frame and rejects it, so nothing lands after cancellation", async () => {
    const h = await fixture({ collectRefs: collectRefs(0, 1, 2), recordAll: true, readerSlowAt: 0, readerSlowMs: 4_000 });
    const scope = await collectWith(h.port, h.envelope);
    const pending = expect(scope.readEvidence(refOf(0))).rejects.toMatchObject({ code: "panel-draining" });
    for (let attempt = 0; attempt < 200; attempt += 1) {
      const seen = await recorded(h.record).catch(() => [] as Recorded[]);
      if (frames(seen).some((frame) => frame.type === "read" && frame.ordinal === 0)) break;
      await new Promise((resolveDelay) => setTimeout(resolveDelay, 10));
    }
    await h.port.closeEvidenceReaders?.();
    await pending;
    await expect(scope.close?.()).rejects.toMatchObject({ code: "panel-draining" });
    const observed = await recorded(h.record);
    expect(frames(observed).filter((frame) => frame.type === "read").map((frame) => frame.ordinal)).toEqual([0]);
  });

  it("aborts a child still in its handshake when the lifecycle closes", async () => {
    const h = await fixture({ collectRefs: collectRefs(0, 1), recordAll: true, readerOpenDelayMs: 4_000 });
    const scope = await collectWith(h.port, h.envelope);
    const pending = scope.readEvidence(refOf(0)).then(() => "resolved", () => "rejected");
    for (let attempt = 0; attempt < 200; attempt += 1) {
      const seen = await recorded(h.record).catch(() => [] as Recorded[]);
      if (frames(seen).some((frame) => frame.type === "open")) break;
      await new Promise((resolveDelay) => setTimeout(resolveDelay, 10));
    }
    const pid = (await recorded(h.record)).find(({ argv }) => argv[1] === "evidence-reader")?.pid;
    expect(pid).toBeTypeOf("number");
    const startedAt = Date.now();
    await h.port.closeEvidenceReaders?.();
    // The child was registered from spawn: closing owns it even before `ready`.
    expect(Date.now() - startedAt).toBeLessThan(2_000);
    expect(() => process.kill(pid!, 0)).toThrow(/ESRCH/);
    const outcome = await Promise.race([pending, new Promise<string>((resolveDelay) => setTimeout(() => resolveDelay("timeout"), 1_000))]);
    expect(outcome).toBe("rejected");
    expect(frames(await recorded(h.record)).filter((frame) => frame.type === "read")).toHaveLength(0);
  });
});

it.each([
  ["an early exit", { readerExitAfterOrdinal: 1 }, "control-peer-exit"],
  ["a timeout reaping after the ack", { readerCloseDelayMs: 2_000 }, "control-peer-timeout"],
] as const)("collectInto logs %s and returns the accepted report", async (_name, knob, errorCode) => {
  const h = await fixture({ collectRefs: collectRefs(0, 1), recordAll: true, ...knob }, { readerCloseTimeoutMs: 500 });
  const t = await driverHarness([{ taskId: "a" }], {
    behaviour: () => "stoppable-silent",
    wrapPort: (port) => ({ ...port, collectWithEvidence: h.port.collectWithEvidence }),
  });
  try {
    const runId = await t.claim();
    await t.until(t.driver(), () => t.body(runId).state === "accepted");
    const log = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    try {
      const report = await collectInto(t.deps, t.body(runId), true);
      expect(report.events.map(({ source }) => source)).toEqual(collectRefs(0, 1));
      expect(t.h.store.db.prepare("SELECT id, hash FROM artifacts WHERE id IN (?, ?) ORDER BY id").all(refOf(0).artifactId, refOf(1).artifactId))
        .toEqual(collectRefs(0, 1).map(({ artifactId, hash }) => ({ id: artifactId, hash })));
      expect(log.mock.calls.map(([line]) => String(line)).join("")).toContain(`${runId}: evidence reader close failed: ${errorCode}`);
      const child = await waitForCommand(h.record, "evidence-reader");
      expect(() => process.kill(child.pid!, 0)).toThrow(/ESRCH/);
    } finally { log.mockRestore(); }
  } finally { await t.h.dispose(); }
});

it("the assembled panel reads this way with no setting", async () => {
  const h = await fixture({ collectRefs: collectRefs(0, 1), recordAll: true });
  const env = { ORCA_CONTROL_DIR: join(h.root, "panel"), ORCA_CCLOOP_BIN: h.binary, ORCA_AGENTS_TABLE: h.table };
  const repos = [{ projectKey: "fixture", path: h.root }];
  const { rejection, ...control } = resolveControlOptions(["--by", "fixture"], env, repos);
  expect(rejection).toBeNull();
  const runtime = (await assembleControlRuntime({ control, env, repos, epoch: "evidence-identity" }))!;
  try {
    const scope = await collectWith(runtime.port, h.envelope);
    for (const ref of collectRefs(0, 1)) await expect(scope.readEvidence(ref)).resolves.toEqual(Buffer.from(EVIDENCE));
    await scope.close?.();
    expect((await recorded(h.record)).map(({ argv }) => argv[1])).toEqual(["collect", "evidence-reader-capability", "evidence-reader", "evidence-reader", "evidence-reader", "evidence-reader"]);
  } finally { await runtime.close(); }
});
