import { chmod, copyFile, mkdtemp, readFile, realpath, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { createCcloopExecutionPort, peerErrorCode } from "../../src/control/ccloopPort.js";
import { EVIDENCE_READER_ITEM_BYTES } from "../../src/control/evidenceReaderClient.js";
import type { ExecutionPort, StartEnvelope } from "../../src/control/executionPort.js";
import type { ArtifactRef } from "../../src/control/types.js";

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

interface PortOptions {
  timeoutMs?: number;
  evidenceReader?: { verifiedCommit?: string; maxSessions?: number };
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
    ...(options.evidenceReader === undefined ? {} : { evidenceReader: options.evidenceReader }),
    ...(options.dispatchedPersonDir === undefined ? {} : { dispatchedPersonDir: options.dispatchedPersonDir }),
  });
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

type Recorded = { argv: string[]; stdin: string };
const recorded = async (path: string): Promise<Recorded[]> =>
  (await readFile(path, "utf8")).trim().split("\n").filter((line) => line !== "").map((line) => JSON.parse(line) as Recorded);

const frames = (records: Recorded[]): Array<Record<string, unknown>> =>
  records.filter((entry) => entry.argv[1] === "evidence-reader").map((entry) => JSON.parse(entry.stdin) as Record<string, unknown>);

const collectRefs = (...indexes: number[]) => indexes.map(refOf);

async function collectWith(port: ExecutionPort, envelope: StartEnvelope) {
  return await port.collectWithEvidence!(envelope, 0);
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
    expect(JSON.parse(observed[1]!.stdin)).toEqual({ input: h.envelope, ref: refOf(0) });
    expect(JSON.parse(observed[2]!.stdin)).toEqual({ input: h.envelope, ref: refOf(1) });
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

  it("falls back to unary before the first request when local capacity is exhausted", async () => {
    const h = await fixture({ collectRefs: collectRefs(0, 1), recordAll: true, readerSlowAt: 0, readerSlowMs: 400 }, { evidenceReader: { maxSessions: 1 } });
    const first = await collectWith(h.port, h.envelope);
    const holding = first.readEvidence(refOf(0));
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const seen = await recorded(h.record).catch(() => [] as Recorded[]);
      if (frames(seen).some((frame) => frame.type === "read" && frame.ordinal === 0)) break;
      await new Promise((resolveDelay) => setTimeout(resolveDelay, 10));
    }
    const second = await collectWith(h.port, h.envelope);
    expect((await second.readEvidence(refOf(0))).toString()).toBe(EVIDENCE);
    expect((await holding).toString()).toBe(EVIDENCE);
    await first.close?.();
    await second.close?.();
    const observed = await recorded(h.record);
    expect(frames(observed).filter((frame) => frame.type === "open")).toHaveLength(1);
    expect(observed.filter((entry) => entry.argv[1] === "read-evidence")).toHaveLength(1);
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
    await scope.close?.();
  });

  it("bounds a refusal frame independently of the item frame", async () => {
    // The peer's own refusal cap is 128 KiB; a frame over it is refused locally rather than shown as a peer refusal.
    const h = await fixture({ collectRefs: collectRefs(0, 1), readerRefuseAt: 0, readerRefuseStderr: `${"x".repeat(129 * 1024)}\n` }, { evidenceReader: {} });
    const scope = await collectWith(h.port, h.envelope);
    await expect(scope.readEvidence(refOf(0))).rejects.toMatchObject({ code: "control-response-too-large" });
    await scope.close?.();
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
    await scope.close?.();
  });

  it("keeps an unexpected child exit as the item's failure, with no retry", async () => {
    const h = await fixture({ collectRefs: collectRefs(0, 1, 2), recordAll: true, readerExitAt: 1, readerExitCode: 1 }, { evidenceReader: {} });
    const scope = await collectWith(h.port, h.envelope);
    expect((await scope.readEvidence(refOf(0))).toString()).toBe(EVIDENCE);
    await expect(scope.readEvidence(refOf(1))).rejects.toMatchObject({ code: "control-peer-exit", detail: "1" });
    await scope.close?.();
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
});

describe("the port's lifecycle boundary owns its reader children", () => {
  it("aborts a delayed frame and rejects it, so nothing lands after cancellation", async () => {
    const h = await fixture({ collectRefs: collectRefs(0, 1, 2), recordAll: true, readerSlowAt: 0, readerSlowMs: 4_000 }, { evidenceReader: {} });
    const scope = await collectWith(h.port, h.envelope);
    const pending = scope.readEvidence(refOf(0));
    for (let attempt = 0; attempt < 200; attempt += 1) {
      const seen = await recorded(h.record).catch(() => [] as Recorded[]);
      if (frames(seen).some((frame) => frame.type === "read" && frame.ordinal === 0)) break;
      await new Promise((resolveDelay) => setTimeout(resolveDelay, 10));
    }
    await h.port.closeEvidenceReaders?.();
    await expect(pending).rejects.toMatchObject({ code: "control-peer-exit" });
    await scope.close?.();
    const observed = await recorded(h.record);
    expect(frames(observed).filter((frame) => frame.type === "read").map((frame) => frame.ordinal)).toEqual([0]);
  });
});