import { chmod, copyFile, mkdtemp, readFile, realpath, rename, writeFile } from "node:fs/promises";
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
 * #644 S14-2: the opt-in, report-scoped reader Orca pairs with ccloop's protocol-1 evidence reader. These criteria
 * drive the real port against a real child process. The fixture speaks the negotiated wire; every failure shape on
 * the client side (fragment, cap, timeout, identity, refusal) is observed here rather than mocked.
 *
 * The default remains the unary reader: the first criterion shows the on-wire bytes are unchanged with no opt-in.
 */
const COMMIT = "a".repeat(40);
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
  evidenceReader?: { verifiedCommit?: string; maxSessions?: number; closeTimeoutMs?: number };
  dispatchedPersonDir?: () => string | undefined;
}

async function fixture(extra: Record<string, unknown> = {}, options: PortOptions = {}) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "orca-reader-scoped-")));
  const binary = join(root, "fake;ccloop");
  await copyFile(resolve("tests/control/fixtures/fake-ccloop-control.mjs"), binary);
  await chmod(binary, 0o700);
  await writeFile(join(root, "build-info.json"), JSON.stringify({ commit: COMMIT }), { mode: 0o600 });
  const record = join(root, "record.json"), table = join(root, "agents.json");
  await writeFile(table, JSON.stringify({ mode: "ok", record, ...extra }), { mode: 0o600 });
  const port = createCcloopExecutionPort({
    binary, agentsTablePath: table, timeoutMs: options.timeoutMs ?? 10_000,
    ...options,
    evidenceReader: options.evidenceReader === undefined ? undefined : { verifiedCommit: COMMIT, ...options.evidenceReader },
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

describe("the report-scoped evidence reader is opt-in", () => {
  it("sends the same unary collect and read-evidence bytes when the opt-in is absent", async () => {
    const h = await fixture({ collectRefs: collectRefs(0, 1), recordAll: true });
    const scope = await collectWith(h.port, h.envelope);
    expect((await scope.readEvidence(refOf(0))).toString()).toBe(EVIDENCE);
    expect((await scope.readEvidence(refOf(1))).toString()).toBe(EVIDENCE);
    await scope.close?.();
    const observed = await recorded(h.record);
    expect(observed.map((entry) => entry.argv)).toEqual([
      ["control", "collect", "--agents", h.table],
      ["control", "read-evidence", "--agents", h.table],
      ["control", "read-evidence", "--agents", h.table],
    ]);
    // Raw on-wire bytes, not a re-serialized object: the unary path is unchanged byte for byte.
    expect(observed[0]!.stdin).toBe(JSON.stringify({ input: h.envelope, afterSeq: 0 }));
    expect(observed[1]!.stdin).toBe(JSON.stringify({ input: h.envelope, ref: refOf(0) }));
    expect(observed[2]!.stdin).toBe(JSON.stringify({ input: h.envelope, ref: refOf(1) }));
  });

  it("never opens a session when the caller does not opt in (stop/recovery path)", async () => {
    const h = await fixture({ collectRefs: collectRefs(0, 1), recordAll: true }, { evidenceReader: {} });
    const scope = await collectWith(h.port, h.envelope, false);
    expect((await scope.readEvidence(refOf(0))).toString()).toBe(EVIDENCE);
    expect((await scope.readEvidence(refOf(1))).toString()).toBe(EVIDENCE);
    await scope.close?.();
    const observed = await recorded(h.record);
    expect(observed.some((entry) => entry.argv[1] === "evidence-reader" || entry.argv[1] === "evidence-reader-capability")).toBe(false);
    expect(observed.filter((entry) => entry.argv[1] === "read-evidence")).toHaveLength(2);
  });
});

describe("the opt-in scoped reader negotiates one ordered report", () => {
  it("opens one capability probe and one session, reads in order and closes", async () => {
    const h = await fixture({ collectRefs: collectRefs(0, 1), recordAll: true }, { evidenceReader: {} });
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

  it("probes the verified release once, not per report or per item", async () => {
    const h = await fixture({ collectRefs: collectRefs(0, 1), recordAll: true }, { evidenceReader: {} });
    for (let round = 0; round < 2; round += 1) {
      const scope = await collectWith(h.port, h.envelope);
      await scope.readEvidence(refOf(0));
      await scope.readEvidence(refOf(1));
      await scope.close?.();
    }
    const observed = await recorded(h.record);
    expect(observed.filter((entry) => entry.argv[1] === "evidence-reader-capability")).toHaveLength(1);
    expect(frames(observed).filter((frame) => frame.type === "open")).toHaveLength(2);
  });

  it("reports each ordinal once and never asks past a refusal", async () => {
    const h = await fixture({ collectRefs: collectRefs(0, 1, 2), recordAll: true, readerRefuseAt: 1 }, { evidenceReader: {} });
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
    const h = await fixture({ collectRefs: refs, recordAll: true }, { evidenceReader: {} });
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

  it("uses the unary path when the peer does not advertise the reader", async () => {
    const h = await fixture({ collectRefs: collectRefs(0, 1), recordAll: true, readerUnsupported: true }, { evidenceReader: {} });
    const scope = await collectWith(h.port, h.envelope);
    expect((await scope.readEvidence(refOf(0))).toString()).toBe(EVIDENCE);
    expect((await scope.readEvidence(refOf(1))).toString()).toBe(EVIDENCE);
    await scope.close?.();
    const observed = await recorded(h.record);
    expect(observed.some((entry) => entry.argv[1] === "evidence-reader")).toBe(false);
    expect(observed.filter((entry) => entry.argv[1] === "read-evidence")).toHaveLength(2);
  });

  it("reserves local capacity before the probe, so concurrent reports cannot over-spawn", async () => {
    const h = await fixture({ collectRefs: collectRefs(0, 1), recordAll: true, readerSlowAt: 0, readerSlowMs: 300 }, { evidenceReader: { maxSessions: 1 } });
    const first = await collectWith(h.port, h.envelope);
    const second = await collectWith(h.port, h.envelope);
    const [a, b] = await Promise.all([first.readEvidence(refOf(0)), second.readEvidence(refOf(0))]);
    expect(a.toString()).toBe(EVIDENCE);
    expect(b.toString()).toBe(EVIDENCE);
    await first.close?.();
    await second.close?.();
    const observed = await recorded(h.record);
    // Exactly one session opened and the other report used the original unary path.
    expect(frames(observed).filter((frame) => frame.type === "open")).toHaveLength(1);
    expect(observed.filter((entry) => entry.argv[1] === "read-evidence")).toHaveLength(1);
    // Concurrent misses share one capability probe.
    expect(observed.filter((entry) => entry.argv[1] === "evidence-reader-capability")).toHaveLength(1);
  });

  it("shares one in-flight capability probe between two admitted reports", async () => {
    const h = await fixture({ collectRefs: collectRefs(0, 1), recordAll: true, readerProbeDelayMs: 300 }, { evidenceReader: { maxSessions: 2 } });
    const scopes = await Promise.all([collectWith(h.port, h.envelope), collectWith(h.port, h.envelope)]);
    await Promise.all(scopes.map((scope) => scope.readEvidence(refOf(0))));
    await Promise.all(scopes.map((scope) => scope.close?.()));
    const observed = await recorded(h.record);
    expect(observed.filter(({ argv }) => argv[1] === "evidence-reader-capability")).toHaveLength(1);
    expect(frames(observed).filter(({ type }) => type === "open")).toHaveLength(2);
  });

  it("keeps a chunk on unary after its first item fell back, even when capacity frees", async () => {
    const h = await fixture({ collectRefs: collectRefs(0, 1), recordAll: true, readerSlowAt: 0, readerSlowMs: 400 }, { evidenceReader: { maxSessions: 1 } });
    const first = await collectWith(h.port, h.envelope);
    const holding = first.readEvidence(refOf(0));
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const seen = await recorded(h.record).catch(() => [] as Recorded[]);
      if (frames(seen).some((frame) => frame.type === "read" && frame.ordinal === 0)) break;
      await new Promise((resolveDelay) => setTimeout(resolveDelay, 10));
    }
    const second = await collectWith(h.port, h.envelope);
    // Item 0 falls back because the slot is held.
    expect((await second.readEvidence(refOf(0))).toString()).toBe(EVIDENCE);
    // Free the slot; item 1 must stay unary rather than open the chunk at ordinal 1.
    expect((await holding).toString()).toBe(EVIDENCE);
    await first.close?.();
    expect((await second.readEvidence(refOf(1))).toString()).toBe(EVIDENCE);
    await second.close?.();
    const observed = await recorded(h.record);
    expect(frames(observed).filter((frame) => frame.type === "open")).toHaveLength(1);
    expect(frames(observed).filter((frame) => frame.type === "read").map((frame) => frame.ordinal)).toEqual([0]);
    expect(observed.filter((entry) => entry.argv[1] === "read-evidence")).toHaveLength(2);
  });
it("uses the original unary path when the envelope cannot fit the handshake frame", async () => {
    const h = await fixture({ collectRefs: collectRefs(0, 1), recordAll: true }, { evidenceReader: {} });
    (h.envelope.work as { contract: unknown }).contract = { objective: "ship", padding: "x".repeat(200 * 1024) };
    const scope = await collectWith(h.port, h.envelope);
    expect((await scope.readEvidence(refOf(0))).toString()).toBe(EVIDENCE);
    expect((await scope.readEvidence(refOf(1))).toString()).toBe(EVIDENCE);
    await scope.close?.();
    const observed = await recorded(h.record);
    expect(observed.some((entry) => entry.argv[1] === "evidence-reader" || entry.argv[1] === "evidence-reader-capability")).toBe(false);
    expect(observed.filter((entry) => entry.argv[1] === "read-evidence")).toHaveLength(2);
  });
});

describe("the scoped reader fails closed on identity, frames and time", () => {
  it("refuses a ready identity other than the verified build", async () => {
    const h = await fixture({ collectRefs: collectRefs(0, 1), recordAll: true, readerCommit: "c".repeat(40) }, { evidenceReader: {} });
    const scope = await collectWith(h.port, h.envelope);
    await expect(scope.readEvidence(refOf(0))).rejects.toMatchObject({ code: "control-binary-invalid", detail: "evidence-reader-identity-mismatch" });
    await scope.close?.();
    const observed = await recorded(h.record);
    expect(frames(observed)).toEqual([{ type: "open", protocol: 1, input: h.envelope, refs: [refOf(0), refOf(1)] }]);
  });

  it("does not open a session for an unverifiable build", async () => {
    const h = await fixture({ collectRefs: collectRefs(0, 1), recordAll: true }, { evidenceReader: { verifiedCommit: "b".repeat(40) } });
    const scope = await collectWith(h.port, h.envelope);
    await expect(scope.readEvidence(refOf(0))).rejects.toMatchObject({ code: "control-binary-invalid" });
    await scope.close?.();
    expect(frames(await recorded(h.record))).toEqual([]);
  });

  it.each([
    { readerUnsupportedExit: 2, readerUnsupportedStderr: "control-command-invalid\n" },
    { readerUnsupportedExit: 1, readerUnsupportedStderr: "control-command-invalid: extra\n" },
  ])("refuses an unexpected capability rejection %# without unary downgrade", async (knob) => {
    const h = await fixture({ collectRefs: collectRefs(0, 1), recordAll: true, readerUnsupported: true, ...knob }, { evidenceReader: {} });
    const scope = await collectWith(h.port, h.envelope);
    await expect(scope.readEvidence(refOf(0))).rejects.toMatchObject({ code: "control-peer-exit" });
    expect((await recorded(h.record)).map(({ argv }) => argv[1])).toEqual(["collect", "evidence-reader-capability"]);
  });

  it("rechecks the binary after an old-peer response before allowing unary fallback", async () => {
    const h = await fixture({ collectRefs: collectRefs(0, 1), recordAll: true, readerUnsupported: true, readerProbeDelayMs: 600 }, { evidenceReader: {} });
    const scope = await collectWith(h.port, h.envelope);
    const refused = expect(scope.readEvidence(refOf(0))).rejects.toMatchObject({ code: "control-binary-invalid" });
    await waitForCommand(h.record, "evidence-reader-capability");
    await rename(h.binary, `${h.binary}-moved`);
    await refused;
    expect((await recorded(h.record)).map(({ argv }) => argv[1])).toEqual(["collect", "evidence-reader-capability"]);
  });

  it.each(["before spawn", "during handshake"] as const)("releases the admission permit on an identity exception %s", async (stage) => {
    const gate = createAdmissionGate();
    const h = await fixture({ collectRefs: collectRefs(0, 1), recordAll: true, readerOpenDelayMs: 600 }, { evidenceReader: {}, admissionGate: gate });
    const scope = await collectWith(h.port, h.envelope);
    if (stage === "before spawn") {
      const enter = gate.enter;
      const { renameSync } = await import("node:fs");
      gate.enter = () => { const release = enter(); renameSync(h.binary, `${h.binary}-moved`); return release; };
    }
    const refused = expect(scope.readEvidence(refOf(0))).rejects.toMatchObject({ code: "control-binary-invalid" });
    const reader = stage === "during handshake" ? await waitForCommand(h.record, "evidence-reader") : undefined;
    if (reader !== undefined) await rename(h.binary, `${h.binary}-moved`);
    await refused;
    let drained = false;
    void gate.beginDrain().beforeWriterTransaction.then(() => { drained = true; });
    await Promise.resolve();
    expect(drained).toBe(true);
    if (reader !== undefined) expect(() => process.kill(reader.pid!, 0)).toThrow(/ESRCH/);
  });

  it("parses a fragmented item frame", async () => {
    const h = await fixture({ collectRefs: collectRefs(0, 1), recordAll: true, readerFragmented: true }, { evidenceReader: {} });
    const scope = await collectWith(h.port, h.envelope);
    expect((await scope.readEvidence(refOf(0))).toString()).toBe(EVIDENCE);
    expect((await scope.readEvidence(refOf(1))).toString()).toBe(EVIDENCE);
    await scope.close?.();
  });

  it("bounds an item frame before buffering it", async () => {
    const h = await fixture({ collectRefs: collectRefs(0, 1), readerPadItemBytes: EVIDENCE_READER_ITEM_BYTES + 1 }, { evidenceReader: {} });
    const scope = await collectWith(h.port, h.envelope);
    await expect(scope.readEvidence(refOf(0))).rejects.toMatchObject({ code: "control-response-too-large" });
    await expect(scope.close?.()).rejects.toMatchObject({ code: "control-response-too-large" });
  });

  it("bounds a refusal frame independently of the item frame", async () => {
    // The peer's own refusal cap is 128 KiB; a frame over it is refused locally rather than shown as a peer refusal.
    const h = await fixture({ collectRefs: collectRefs(0, 1), readerRefuseAt: 0, readerRefuseStderr: `${"x".repeat(129 * 1024)}\n` }, { evidenceReader: {} });
    const scope = await collectWith(h.port, h.envelope);
    await expect(scope.readEvidence(refOf(0))).rejects.toMatchObject({ code: "control-response-too-large" });
    await expect(scope.close?.()).rejects.toMatchObject({ code: "control-response-too-large" });
  });

  it("rejects an over-bound refusal before its LF arrives", async () => {
    const h = await fixture({ collectRefs: collectRefs(0, 1), readerRefuseAt: 0, readerStallRefusalAt: 0, readerRefuseStderr: `${"x".repeat(128 * 1024)}\n` }, { evidenceReader: {}, timeoutMs: 1_800 });
    const scope = await collectWith(h.port, h.envelope);
    await expect(scope.readEvidence(refOf(0))).rejects.toMatchObject({ code: "control-response-too-large" });
    await expect(scope.close?.()).rejects.toMatchObject({ code: "control-response-too-large" });
  });

  it("rejects a legacy result above 16 MiB even when its item frame fits", async () => {
    const h = await fixture({ collectRefs: collectRefs(0, 1), readerEncodedResultBytes: 16 * 1024 * 1024 + 1 }, { evidenceReader: {} });
    const scope = await collectWith(h.port, h.envelope);
    await expect(scope.readEvidence(refOf(0))).rejects.toMatchObject({ code: "control-response-too-large" });
    await scope.close?.();
  });

  it("does not send ordinal zero once its absolute deadline has expired", async () => {
    const h = await fixture({ recordAll: true });
    const { session, ready } = startEvidenceReaderSession({ binary: h.binary, agentsTablePath: h.table, env: process.env,
      timeoutMs: 1_000, expectedCommit: COMMIT, open: { input: h.envelope, refs: collectRefs(0, 1) } });
    try {
      await ready();
      await new Promise((resolveDelay) => setTimeout(resolveDelay, 1_010));
      await expect(session.read(0)).rejects.toMatchObject({ code: "control-peer-timeout" });
      expect(frames(await recorded(h.record)).map(({ type }) => type)).toEqual(["open"]);
    } finally { await session.abort(); }
  });

  it("gives the first item the launch-and-handshake budget", async () => {
    const h = await fixture({ collectRefs: collectRefs(0, 1), readerOpenDelayMs: 4_000 }, { evidenceReader: {}, timeoutMs: 1_200 });
    const scope = await collectWith(h.port, h.envelope);
    await expect(scope.readEvidence(refOf(0))).rejects.toMatchObject({ code: "control-peer-timeout" });
    await scope.close?.();
  });

  it("gives later items their own request budget", async () => {
    const h = await fixture({ collectRefs: collectRefs(0, 1), readerSlowAt: 1, readerSlowMs: 4_000 }, { evidenceReader: {}, timeoutMs: 1_200 });
    const scope = await collectWith(h.port, h.envelope);
    expect((await scope.readEvidence(refOf(0))).toString()).toBe(EVIDENCE);
    await expect(scope.readEvidence(refOf(1))).rejects.toMatchObject({ code: "control-peer-timeout" });
    await expect(scope.close?.()).rejects.toMatchObject({ code: "control-peer-timeout" });
  });

  it("keeps an unexpected child exit as the item's failure, with no retry", async () => {
    const h = await fixture({ collectRefs: collectRefs(0, 1, 2), recordAll: true, readerExitAt: 1, readerExitCode: 1 }, { evidenceReader: {} });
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
    const h = await fixture({ collectRefs: collectRefs(0, 1), recordAll: true }, { evidenceReader: {}, dispatchedPersonDir: () => personDir });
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
    const h = await fixture({ collectRefs: collectRefs(0, 1), readerInvalidUtf8At: 0 }, { evidenceReader: {} });
    const scope = await collectWith(h.port, h.envelope);
    await expect(scope.readEvidence(refOf(0))).rejects.toMatchObject({ code: "control-response-invalid", detail: "evidence-reader-utf8" });
    await expect(scope.close?.()).rejects.toBeTruthy();
  });

  it("reassembles a multibyte character split across reply chunks", async () => {
    const h = await fixture({ collectRefs: collectRefs(0, 1), readerRefuseAt: 0, readerRefuseStderr: "中文\n", readerSplitMultibyte: true }, { evidenceReader: {} });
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
    const h = await fixture({ collectRefs: collectRefs(0, 1), ...knob }, { evidenceReader: {} });
    const scope = await collectWith(h.port, h.envelope);
    await expect(scope.readEvidence(refOf(0))).rejects.toMatchObject({ code: "control-response-invalid" });
    await scope.close?.();
  });

  it.each(["duplicate", "trailing"] as const)("surfaces %s bytes after an item through close", async (kind) => {
    const h = await fixture({ collectRefs: collectRefs(0, 1), ...(kind === "duplicate" ? { readerDuplicateAt: 0 } : { readerTrailingAt: 0 }) }, { evidenceReader: {} });
    const scope = await collectWith(h.port, h.envelope);
    expect((await scope.readEvidence(refOf(0))).toString()).toBe(EVIDENCE);
    await expect(scope.close?.()).rejects.toMatchObject({ code: "control-response-invalid" });
  });

  it("bounds stderr and never inflates the later readback", async () => {
    const h = await fixture({ collectRefs: collectRefs(0, 1), readerStderrAt: 0, readerStderrBytes: 24 * 1024 * 1024 + 1 }, { evidenceReader: {} });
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
    // 600 ms open + 600 ms item under a 900 ms first budget: two full budgets would pass, one shared budget cannot.
    const h = await fixture({ collectRefs: collectRefs(0, 1), readerOpenDelayMs: 600, readerSlowAt: 0, readerSlowMs: 600 }, { evidenceReader: {}, timeoutMs: 900 });
    const scope = await collectWith(h.port, h.envelope);
    await expect(scope.readEvidence(refOf(0))).rejects.toMatchObject({ code: "control-peer-timeout" });
    await expect(scope.close?.()).rejects.toMatchObject({ code: "control-peer-timeout" });
  });

  it("reports an early child exit after an item as a close failure", async () => {
    const h = await fixture({ collectRefs: collectRefs(0, 1), readerExitAfterOrdinal: 0 }, { evidenceReader: {} });
    const scope = await collectWith(h.port, h.envelope);
    expect((await scope.readEvidence(refOf(0))).toString()).toBe(EVIDENCE);
    await expect(scope.close?.()).rejects.toMatchObject({ code: "control-peer-exit" });
  });

  it("reports a reap timeout after the closed ack as a close failure", async () => {
    // The child acks `closed`, then stays alive past the reap deadline.
    const h = await fixture({ collectRefs: collectRefs(0, 1), recordAll: true, readerCloseDelayMs: 2_000 }, { evidenceReader: { closeTimeoutMs: 150 } });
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
    const h = await fixture({ collectRefs: collectRefs(0, 1, 2), recordAll: true, readerSlowAt: 0, readerSlowMs: 4_000 }, { evidenceReader: {} });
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
    const h = await fixture({ collectRefs: collectRefs(0, 1), recordAll: true, readerOpenDelayMs: 4_000 }, { evidenceReader: {} });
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
  const h = await fixture({ collectRefs: collectRefs(0, 1), recordAll: true, ...knob }, { evidenceReader: { closeTimeoutMs: 500 } });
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

it("keeps an arbitrary binary override unary at production assembly even with matching build-info", async () => {
  const h = await fixture({ collectRefs: collectRefs(0, 1), recordAll: true });
  const env = { ORCA_CONTROL_DIR: join(h.root, "panel"), ORCA_CCLOOP_BIN: h.binary, ORCA_AGENTS_TABLE: h.table, ORCA_EVIDENCE_READER: "1" };
  const repos = [{ projectKey: "fixture", path: h.root }];
  const { rejection, ...control } = resolveControlOptions(["--by", "fixture"], env, repos);
  expect(rejection).toBeNull();
  const runtime = (await assembleControlRuntime({ control, env, repos, epoch: "evidence-identity" }))!;
  try {
    const scope = await collectWith(runtime.port, h.envelope);
    for (const ref of collectRefs(0, 1)) await expect(scope.readEvidence(ref)).resolves.toEqual(Buffer.from(EVIDENCE));
    await scope.close?.();
    expect((await recorded(h.record)).map(({ argv }) => argv[1])).toEqual(["collect", "read-evidence", "read-evidence"]);
  } finally { await runtime.close(); }
});
