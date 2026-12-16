import { execFileSync, fork } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { fixRunIdOf } from "../../src/control/correctionState.js";
import { correctionPublicationObserver } from "../../src/control/correctionPublication.js";
import { deriveRows } from "../../src/corrections/derive.js";
import type { Correction } from "../../src/corrections/schema.js";
import type { DecisionEvent } from "../../src/ledger/schema.js";
import { exportCorrectionsPass, readExports } from "../../src/memory/correctionExport.js";
import { observeCorrectionSource } from "./fixedCorrectionEvidence.js";

// #694 offline rehearsal, agent-ab8812ea0220aee4b, 2026-12-16, base cea229427233a1bc9def609da34158c23d5b45b9.
const projectKey = "example.invalid/fixture/corrections";
const ref = "refs/heads/observed";
const correction: Correction = {
  id: "fixture-correction", projectKey, decisionId: "fixture-run/1", kind: "wrong",
  chose_instead: "disk journal", because: "Recovery needs a record", at: "2026-12-16T00:00:00Z", by: "owner@example.invalid",
};
const original: DecisionEvent = {
  ev: "decision", id: "fixture-run/1", run: "fixture-run", at: "2026-12-16T00:00:00Z", scope: "repo", kind: "interface",
  question: "Where is A recorded?", chose: "A memory buffer", alternatives: [{ option: "disk journal", why_not: "cost" }], because: "Synthetic reason",
  undo: { how: "Restore the journal", cost: "one file", blast_radius: "fixture only" },
};
const textA = 'Orca correction: for "Where is A recorded?" an agent chose "A memory buffer"; the person ruled it wrong.'
  + ' Instead: "disk journal". Because: Recovery needs a record. [decision fixture-run/1; correction fixture-correction]';
const fixRunId = fixRunIdOf(correction);
const closing = deriveRows({ correction, original, choseInstead: "disk journal", undo: { how: "Restore the journal" },
  at: "2026-12-16T01:00:00Z", runId: fixRunId });

const roots: string[] = [];
async function ownedRoot(): Promise<string> {
  const root = await realpath(await mkdtemp(join(tmpdir(), "correction-intent-")));
  roots.push(root);
  return root;
}
const stopPeers: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  await Promise.all(stopPeers.splice(0).map((stop) => stop()));
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

function fixtureEnvironment(root: string): NodeJS.ProcessEnv {
  return {
    PATH: "/usr/bin:/bin", HOME: root, TMPDIR: root, LC_ALL: "C",
    GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_TERMINAL_PROMPT: "0",
    GIT_NO_REPLACE_OBJECTS: "1", GIT_ALLOW_PROTOCOL: "file",
  };
}

async function repository() {
  const root = await ownedRoot();
  const repo = join(root, "repo");
  const correctionsDir = join(root, "legacy-exports");
  await mkdir(repo, { mode: 0o700 });
  await mkdir(correctionsDir, { mode: 0o700 });
  const env = fixtureEnvironment(root);
  const git = (args: string[], input?: string | Buffer): string => execFileSync("git", [
    "-c", "user.name=Orca Fixture", "-c", "user.email=fixture@example.invalid", "-c", "core.hooksPath=/dev/null", ...args,
  ], { cwd: repo, encoding: "utf8", env, input, timeout: 5_000, maxBuffer: 256 * 1024 }).trim();
  git(["init", "-q", "-b", "work"]);
  git(["remote", "add", "origin", "https://example.invalid/fixture/corrections.git"]);
  const ledgerDir = join(repo, ".decisions");
  await mkdir(ledgerDir, { mode: 0o700 });
  const commit = async (rows: unknown[], message: string): Promise<string> => {
    await writeFile(join(ledgerDir, "fixture.jsonl"), `unrelated prose\n${rows.map((row) => JSON.stringify(row)).join("\n")}\n`, { mode: 0o600 });
    git(["add", "--", ".decisions"]);
    git(["commit", "-qm", message]);
    return git(["rev-parse", "HEAD"]);
  };
  const a = await commit([original, closing.decision, closing.overturned], "A closes the correction");
  const b = await commit([{ ...original, question: "Where is B recorded?", chose: "B volatile cache" }], "B reopens the correction");
  git(["update-ref", ref, a]);
  // gitExec merges overrides onto process.env. Explicitly clear every inherited key from that merge.
  const gitOptions = { timeoutMs: 5_000, maxBuffer: 256 * 1024,
    env: { ...Object.fromEntries(Object.keys(process.env).map((key) => [key, undefined])), ...env } };
  const observe = (afterResolve?: (oid: string) => void, namedRef = ref, target = correction) =>
    observeCorrectionSource({ repo, ref: namedRef, correction: target, fixRunId, gitOptions, afterResolve });
  return { root, repo, correctionsDir, env, git, gitOptions, commit, a, b, observe };
}

async function withFixtureEnvironment<T>(env: NodeJS.ProcessEnv, run: () => Promise<T>): Promise<T> {
  // The legacy exporter's second Git read has no environment injection seam. Scope its default environment in this worker.
  const previous = process.env;
  process.env = env;
  try { return await run(); } finally { process.env = previous; }
}

function identity(oid: string | null, namedRef = ref) {
  return { projectKey, ref: namedRef, oid, correctionId: correction.id, fixRunId };
}

describe("one immutable Git object for correction evidence", () => {
  // Ruling: 2026-12-16 user authorized the necessary criterion change; the approved source slice replaces the
  // witnessed legacy B publication with the A content from the actual production observer.
  it("does not read a moved ref again after the production observer prepared a publication", async () => {
    const r = await repository();
    const sent: unknown[] = [];
    const result = await withFixtureEnvironment(r.env, () => exportCorrectionsPass({
      ccmemBin: "/unused-fixture-receiver", env: r.env, correctionsDir: r.correctionsDir,
      listCorrections: async (options) => {
        const source = await correctionPublicationObserver(options)(r.repo, ref, correction, fixRunId);
        expect(source).toMatchObject({ state: "landed", oid: r.a });
        r.git(["update-ref", ref, r.b, r.a]);
        return [{ correction, source, repositoryPath: r.repo, withdrawn: null }];
      },
      call: async (_bin, _env, cwd, verb, input) => {
        sent.push({ cwd, verb, input });
        return { kind: "ok", body: { memoryId: 1 } };
      },
    }));
    expect(result.upserted).toEqual([correction.id]);
    expect(sent).toEqual([{ cwd: r.repo, verb: "upsert", input: { version: 1, id: correction.id, content: textA } }]);
  });

  it("does not treat a similarly named tag as the target ref", async () => {
    const r = await repository();
    const missing = "refs/remotes/fixture/main";
    r.git(["update-ref", `refs/tags/${missing}`, r.a]);
    // Prove the alias is actually recognized by the generic Git lookup.
    expect(r.git(["rev-parse", "--verify", `${missing}^{commit}`])).toBe(r.a);
    expect(await correctionPublicationObserver(r.gitOptions)(r.repo, missing, correction, fixRunId)).toEqual({ state: "unavailable", reason: "tree" });
  });

  it("does not merge a closing and overturn from distinct Git paths that decode alike", async () => {
    const r = await repository();
    const entries = [original, closing.decision, closing.overturned].map((row, index) => {
      const blob = r.git(["hash-object", "-w", "--stdin"], `${JSON.stringify(row)}\n`);
      return Buffer.concat([Buffer.from(`100644 blob ${blob}\t`), Buffer.from([0xfd + index]), Buffer.from(".jsonl\0")]);
    });
    const ledger = r.git(["mktree", "-z"], Buffer.concat(entries));
    const tree = r.git(["mktree"], `040000 tree ${ledger}\t.decisions\n`);
    const oid = r.git(["commit-tree", tree, "-m", "closing and edge in separate files"]);
    r.git(["update-ref", ref, oid, r.a]);
    expect(await correctionPublicationObserver(r.gitOptions)(r.repo, ref, correction, fixRunId)).toEqual({ state: "unavailable", reason: "overturn" });
  });

  it("renders A after the ref moves and observes open at B on a fresh read", async () => {
    const r = await repository();
    const pinned = await r.observe((resolved) => {
      expect(resolved).toBe(r.a);
      r.git(["update-ref", ref, r.b, r.a]);
    });
    expect(pinned).toEqual({ state: "closed", source: identity(r.a), content: textA });
    expect(await r.observe()).toEqual({ state: "open", source: identity(r.b) });
  });

  it("ignores an installed replacement object for the resolved OID", async () => {
    const r = await repository();
    r.git(["replace", r.a, r.b]);
    expect(r.git(["rev-parse", `refs/replace/${r.a}`])).toBe(r.b);
    expect(await r.observe()).toEqual({ state: "closed", source: identity(r.a), content: textA });
  });

  it("refuses to render matched rows from a repository with a different project identity", async () => {
    const r = await repository();
    const other = "example.invalid/fixture/unrelated";
    expect(await r.observe(undefined, ref, { ...correction, projectKey: other })).toEqual({
      state: "unreadable", source: { ...identity(r.a), projectKey: other },
    });
  });

  it("does not close on a unique closing decision that names a different correction", async () => {
    const r = await repository();
    const oid = await r.commit([original, { ...closing.decision, evidence: ["correction fixture-correction-other"] }], "different correction");
    r.git(["update-ref", ref, oid, r.a]);
    expect(await r.observe()).toEqual({ state: "open", source: identity(oid) });
  });

  it.each([
    { label: "closing", duplicate: { ...closing.decision, evidence: ["correction unrelated"] } },
    { label: "original", duplicate: { ...original, chose: null } },
  ])("refuses a duplicate $label decision ID before inspecting its fields", async ({ duplicate }) => {
    const r = await repository();
    const oid = await r.commit([original, closing.decision, duplicate], "duplicate candidate");
    r.git(["update-ref", ref, oid, r.a]);
    expect(await r.observe()).toEqual({ state: "ambiguous", source: identity(oid) });
  });

  it("distinguishes a missing ref, an unreadable tree, and an indeterminate named original", async () => {
    const r = await repository();
    const missing = "refs/heads/missing";
    expect(await r.observe(undefined, missing)).toEqual({ state: "unresolved", source: identity(null, missing) });

    const blobOID = "f".repeat(r.a.length);
    const ledger = r.git(["mktree", "--missing"], `100644 blob ${blobOID}\tmissing.jsonl\n`);
    const tree = r.git(["mktree"], `040000 tree ${ledger}\t.decisions\n`);
    const broken = r.git(["commit-tree", tree, "-m", "missing blob"]);
    r.git(["update-ref", ref, broken, r.a]);
    expect(await r.observe()).toEqual({ state: "unreadable", source: identity(broken) });

    const missingOriginal = await r.commit([closing.decision], "closing without the original");
    r.git(["update-ref", ref, missingOriginal, broken]);
    expect(await r.observe()).toEqual({ state: "unreadable", source: identity(missingOriginal) });
    expect(await r.observe(undefined, ref, { ...correction, decisionId: undefined, runId: "fixture-run", pendingId: "fixture-pending" })).toEqual({
      state: "closed", source: identity(missingOriginal),
      content: "Orca correction: the person ruled an agent's pending decision fixture-pending of run fixture-run wrong."
        + ' Instead: "disk journal". Because: Recovery needs a record. [pending decision fixture-pending of run fixture-run; correction fixture-correction]',
    });
  });
});

type Evidence = Awaited<ReturnType<typeof observeCorrectionSource>>["source"];
type Intent = {
  id: string; sequence: number; destination: string; verb: "upsert" | "withdraw";
  source: Evidence; sha256: string; bytes: Buffer;
};
type Receipt = Pick<Intent, "id" | "sequence" | "destination" | "verb" | "sha256"> & {
  memoryId: number; effect: "inserted" | "unchanged" | "withdrawn";
};
type Transmission = { kind: "sent"; producerPid: number; pendingAtSend: boolean; operation: Intent };
type Committed = { kind: "committed"; receiverPid: number; receipt: Receipt };
type Reply = Transmission | Committed | { kind: "acknowledged" | "pending" } | { kind: "refused"; reason: string };

const peerFile = fileURLToPath(new URL("./fixtures/correctionIntentPeer.mjs", import.meta.url));
function startPeer(root: string, role: "producer" | "receiver") {
  const child = fork(peerFile, [role, projectKey], {
    cwd: root, env: fixtureEnvironment(root), execArgv: [], serialization: "advanced", stdio: ["ignore", "ignore", "pipe", "ipc"],
  });
  let stderr = "";
  child.stderr?.on("data", (chunk: Buffer) => { if (stderr.length < 4096) stderr += chunk.toString(); });
  const exit = new Promise<{ code: number | null; signal: NodeJS.Signals | null; error?: string }>((resolve) => {
    child.once("error", (error) => resolve({ code: null, signal: null, error: error.message }));
    child.once("close", (code, signal) => resolve({ code, signal }));
  });
  const interrupt = () => {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    return exit;
  };
  stopPeers.push(interrupt);
  return {
    pid: child.pid,
    interrupt,
    async ask(message: object): Promise<Reply> {
      const listen = new AbortController();
      const timeout = setTimeout(() => listen.abort(), 5_000);
      const reply = once(child, "message", { signal: listen.signal });
      try {
        const sendError = new Promise<never>((_resolve, reject) => {
          child.send(message, (error) => { if (error) reject(error); });
        });
        return await Promise.race([
          reply.then(([value]) => value as Reply),
          exit.then((result) => { throw new Error(`${role} exited: ${JSON.stringify(result)}\n${stderr}`); }),
          sendError,
        ]);
      } finally { clearTimeout(timeout); listen.abort(); }
    },
  };
}

type Peer = ReturnType<typeof startPeer>;
const targetId = correction.id;
const controlId = "unrelated-correction";
const controlText = "Synthetic unrelated memory remains recallable.";

function fromDatabase(root: string, role: "producer" | "receiver", sql: string, ...bindings: (number | string)[]) {
  const db = new DatabaseSync(join(root, `${role}.sqlite`), { readOnly: true });
  try { return db.prepare(sql).all(...bindings); } finally { db.close(); }
}

function journal(root: string, id: string, sequence: number) {
  const row = fromDatabase(root, "producer", "SELECT * FROM intents WHERE id=? AND sequence=?", id, sequence)[0];
  if (row === undefined) throw new Error(`Missing committed intent ${id}/${sequence}`);
  return { ...row, bytes: Buffer.from(row.bytes as Uint8Array), source: JSON.parse(String(row.source)),
    receipt: row.receipt === null ? null : JSON.parse(String(row.receipt)) };
}

function received(root: string, id: string) {
  return fromDatabase(root, "receiver", `SELECT producer_pid AS producerPid, sha256, bytes FROM deliveries
    WHERE destination=? AND id=? ORDER BY rowid`, projectKey, id)
    .map((row) => ({ ...row, bytes: Buffer.from(row.bytes as Uint8Array) }));
}

function recall(root: string) {
  return fromDatabase(root, "receiver", `SELECT id, memory_id AS memoryId, content FROM memories
    WHERE destination=? AND active=1 ORDER BY id`, projectKey);
}

function makeIntent(source: Evidence, sequence: number, content?: string): Intent {
  const id = source.correctionId;
  const verb = content === undefined ? "withdraw" : "upsert";
  const bytes = Buffer.from(JSON.stringify(content === undefined ? { version: 1, id } : { version: 1, id, content }, null, 2) + "\n");
  return { id, sequence, destination: source.projectKey, verb, source, bytes, sha256: digest(bytes) };
}

function digest(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

async function submit(producer: Peer, operation: Intent) {
  const signal = await producer.ask({ type: "submit", operation });
  expect(signal).toMatchObject({ kind: "sent", pendingAtSend: true });
  expect(signal).toEqual({ kind: "sent", producerPid: producer.pid, pendingAtSend: true, operation });
  return signal as Transmission;
}

async function deliver(receiver: Peer, transmission: Transmission) {
  const reply = await receiver.ask({ type: "deliver", transmission });
  const { bytes: _bytes, source: _source, ...identity } = transmission.operation;
  expect(reply).toEqual({ kind: "committed", receiverPid: receiver.pid,
    receipt: { ...identity, memoryId: expect.any(Number), effect: expect.stringMatching(/^(inserted|unchanged|withdrawn)$/) } });
  return (reply as Committed).receipt;
}

async function interruptAfterEffect() {
  const r = await repository();
  const observed = await r.observe();
  if (observed.state !== "closed") throw new Error(`Expected A to be closed, got ${observed.state}`);
  const producer = startPeer(r.root, "producer");
  const receiver = startPeer(r.root, "receiver");
  expect(producer.pid).not.toBe(receiver.pid);

  const unrelated = makeIntent({ ...observed.source, correctionId: controlId }, 1, controlText);
  const controlReceipt = await deliver(receiver, await submit(producer, unrelated));
  expect(await producer.ask({ type: "receipt", receipt: controlReceipt })).toEqual({ kind: "acknowledged" });
  const control = { id: controlId, content: controlText, memoryId: controlReceipt.memoryId };

  const upsert = makeIntent(observed.source, 1, observed.content);
  const early = { kind: "sent", producerPid: producer.pid, operation: upsert };
  expect(await receiver.ask({ type: "deliver", transmission: early })).toEqual({ kind: "refused", reason: "no-committed-pending-intent" });
  const transmission = await submit(producer, upsert);
  // Parent opens its own producer connection before forwarding the IPC message to the receiver.
  expect(journal(r.root, targetId, 1)).toEqual({ ...upsert, state: "pending", receipt: null });
  expect(recall(r.root)).toEqual([control]);
  const heldReceipt = await deliver(receiver, transmission);
  expect(heldReceipt.effect).toBe("inserted");
  // The receiver has committed. The test holds its reply, so no response has reached the producer.
  expect(received(r.root, targetId)).toEqual([{ producerPid: producer.pid, sha256: upsert.sha256, bytes: upsert.bytes }]);
  expect(recall(r.root)).toEqual([{ id: targetId, content: textA, memoryId: heldReceipt.memoryId }, control]);
  expect(journal(r.root, targetId, 1)).toMatchObject({ state: "pending", receipt: null });
  expect(await producer.interrupt()).toEqual({ code: null, signal: "SIGKILL" });
  expect(journal(r.root, targetId, 1)).toEqual({ ...upsert, state: "pending", receipt: null });
  r.git(["update-ref", ref, r.b, r.a]);
  const fresh = await r.observe();
  expect(fresh).toEqual({ state: "open", source: identity(r.b) });
  const restarted = startPeer(r.root, "producer");
  expect(restarted.pid).not.toBe(producer.pid);
  return { r, receiver, restarted, upsert, transmission, heldReceipt, control, fresh };
}

describe("pending intent through a process interruption (fixture receiver)", () => {
  it("leaves the v1 target visible when the receiver commits and v1 loses the reply before recording export", async () => {
    const r = await repository();
    const receiver = startPeer(r.root, "receiver");
    let withdrawn: { by: string; at: string } | null = null;
    const pass = () => withFixtureEnvironment(r.env, () => exportCorrectionsPass({
      ccmemBin: "/unused-fixture-receiver", env: r.env, correctionsDir: r.correctionsDir,
      listCorrections: async (options) => [{ correction, repositoryPath: r.repo, withdrawn,
        source: withdrawn === null ? await correctionPublicationObserver(options)(r.repo, ref, correction, fixRunId) : { state: "open" } }],
      call: async (_bin, _env, cwd, verb, input) => {
        expect(cwd).toBe(r.repo);
        const legacy = await receiver.ask({ type: "legacy", verb, destination: projectKey, bytes: Buffer.from(JSON.stringify(input)) });
        expect(legacy).toMatchObject({ kind: "committed", receipt: { effect: "inserted" } });
        throw new Error("lost reply after fixture receiver commit");
      },
    }));
    await expect(pass()).rejects.toThrow("lost reply after fixture receiver commit");
    const visible = [{ id: targetId, content: textA, memoryId: expect.any(Number) }];
    expect(recall(r.root)).toEqual(visible);
    expect((await readExports(r.correctionsDir)).rows).toEqual({});
    r.git(["update-ref", ref, r.b, r.a]);
    withdrawn = { by: "owner@example.invalid", at: "2026-12-16T02:00:00Z" };
    expect(await pass()).toEqual({ upserted: [], withdrawn: [], failed: [], refused: [] });
    expect(recall(r.root)).toEqual(visible);
    expect(received(r.root, targetId)).toHaveLength(1);
  });

  it("resends the exact committed bytes after restart and attaches only a matching receipt", async () => {
    const { r, receiver, restarted, upsert, transmission, heldReceipt, control } = await interruptAfterEffect();
    const compact = Buffer.from(JSON.stringify(JSON.parse(upsert.bytes.toString("utf8"))));
    expect(compact.equals(upsert.bytes)).toBe(false);
    for (const operation of [
      { ...upsert, sha256: digest(compact), bytes: compact },
      { ...upsert, destination: "example.invalid/different/scope" },
      { ...makeIntent(upsert.source, 1), destination: upsert.destination },
    ]) {
      expect(await restarted.ask({ type: "submit", operation })).toEqual({ kind: "refused", reason: "intent-conflict" });
    }
    for (const disposition of ["unknown", "refused"]) {
      expect(await restarted.ask({ type: "delivery-result", id: targetId, sequence: 1, disposition })).toEqual({ kind: "pending" });
      expect(journal(r.root, targetId, 1)).toEqual({ ...upsert, state: "pending", receipt: null });
    }
    for (const receipt of [
      { ...heldReceipt, sha256: "0".repeat(64) },
      { ...heldReceipt, destination: "example.invalid/different/scope" },
      { ...heldReceipt, verb: "withdraw" },
    ]) {
      expect(await restarted.ask({ type: "receipt", receipt })).toEqual({ kind: "refused", reason: "receipt-conflict" });
      expect(journal(r.root, targetId, 1)).toEqual({ ...upsert, state: "pending", receipt: null });
    }
    expect(received(r.root, targetId)).toHaveLength(1);

    const retried = await restarted.ask({ type: "retry", id: targetId, sequence: 1 });
    if (retried.kind !== "sent") throw new Error(`Restart did not emit a retry: ${retried.kind}`);
    expect(retried.operation.bytes.toString("base64")).toBe(upsert.bytes.toString("base64"));
    expect(retried).toEqual({ kind: "sent", producerPid: restarted.pid, pendingAtSend: true, operation: upsert });
    const retryReceipt = await deliver(receiver, retried);
    expect(retryReceipt).toEqual({ ...heldReceipt, effect: "unchanged" });
    expect(received(r.root, targetId)).toEqual([
      { producerPid: transmission.producerPid, sha256: upsert.sha256, bytes: upsert.bytes },
      { producerPid: restarted.pid, sha256: upsert.sha256, bytes: upsert.bytes },
    ]);
    expect(recall(r.root)).toEqual([{ id: targetId, content: textA, memoryId: heldReceipt.memoryId }, control]);
    expect(fromDatabase(r.root, "receiver", "SELECT memory_id FROM memories WHERE destination=? AND id=?", projectKey, targetId))
      .toEqual([{ memory_id: heldReceipt.memoryId }]);
    expect(await restarted.ask({ type: "receipt", receipt: retryReceipt })).toEqual({ kind: "acknowledged" });
    expect(journal(r.root, targetId, 1)).toEqual({ ...upsert, state: "acknowledged", receipt: retryReceipt });
  });

  it("withdraws directly with the upsert still unacknowledged and refuses old resends and receipts", async () => {
    const { r, receiver, restarted, upsert, transmission, heldReceipt, control, fresh } = await interruptAfterEffect();
    const withdrawal = makeIntent(fresh.source, 2);
    const withdrawalTransmission = await submit(restarted, withdrawal);
    expect(journal(r.root, targetId, 2)).toEqual({ ...withdrawal, state: "pending", receipt: null });
    const receipt = await deliver(receiver, withdrawalTransmission);
    expect(receipt).toMatchObject({ effect: "withdrawn", memoryId: heldReceipt.memoryId });
    expect(recall(r.root)).toEqual([control]);
    const assertOldRefused = async () => {
      expect(await restarted.ask({ type: "retry", id: targetId, sequence: 1 })).toEqual({ kind: "refused", reason: "stale-intent" });
      expect(await restarted.ask({ type: "submit", operation: upsert })).toEqual({ kind: "refused", reason: "stale-intent" });
      expect(await restarted.ask({ type: "receipt", receipt: heldReceipt })).toEqual({ kind: "refused", reason: "not-current" });
      expect(journal(r.root, targetId, 1)).toEqual({ ...upsert, state: "pending", receipt: null });
    };
    // A committed withdrawal blocks old retries even while its own receipt is still withheld.
    await assertOldRefused();
    expect(journal(r.root, targetId, 2)).toEqual({ ...withdrawal, state: "pending", receipt: null });
    expect(await restarted.ask({ type: "receipt", receipt })).toEqual({ kind: "acknowledged" });
    await assertOldRefused();
    expect(journal(r.root, targetId, 2)).toEqual({ ...withdrawal, state: "acknowledged", receipt });
    expect(received(r.root, targetId)).toEqual([
      { producerPid: transmission.producerPid, sha256: upsert.sha256, bytes: upsert.bytes },
      { producerPid: restarted.pid, sha256: withdrawal.sha256, bytes: withdrawal.bytes },
    ]);
    expect(recall(r.root)).toEqual([control]);
  });
});
