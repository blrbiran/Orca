import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { ControlError } from "./errors.js";

/**
 * #644 S14-2, Orca side of ccloop's protocol-1 evidence reader.
 *
 * One child owns one report's ordered members. Orca sends `open` once, then one `read` at a time in order and only
 * after the previous member was admitted by its caller; `close` ends the negotiation. Every reply is one LF-terminated
 * JSON frame, and every bound counts the LF (ccloop `src/control/evidenceReaderV1.ts`).
 *
 * This module is transport only: the envelope, members, ordering, hash validation and archive remain the caller's.
 * A refusal is rethrown as the same `control-peer-exit` the unary request produces, so callers keep one failure
 * vocabulary. There is no retry here, and none is offered to callers.
 */
export const EVIDENCE_READER_OPEN_BYTES = 128 * 1024;
export const EVIDENCE_READER_REQUEST_BYTES = 1024;
/** The peer's complete unary encoded response cap plus room for this frame's metadata (ccloop MAX_CONTROL_BYTES + 256). */
const LEGACY_RESPONSE_BYTES = 16 * 1024 * 1024;
export const EVIDENCE_READER_ITEM_BYTES = LEGACY_RESPONSE_BYTES + 256;
export const EVIDENCE_READER_REFUSAL_BYTES = 128 * 1024;
/** The unary transport's per-stream bound, kept for the session's stderr. */
const EVIDENCE_READER_STDERR_BYTES = 24 * 1024 * 1024;
/** A close is negotiated and bounded on its own; a peer that never answers is killed and reaped. */
export const EVIDENCE_READER_CLOSE_TIMEOUT_MS = 5_000;

export interface EvidenceReaderSession {
  /** Sends the next ordinal and answers its legacy result object; throws the mapped refusal or transport failure. */
  read(ordinal: number): Promise<unknown>;
  /** Negotiates `close` and awaits the process exit; a failure is rethrown after the process is reaped. */
  close(): Promise<void>;
  /** Synchronously fails any pending reply, kills the process and awaits the exit. */
  abort(): Promise<void>;
}

export interface OpenEvidenceReaderOptions {
  binary: string;
  agentsTablePath: string;
  env: NodeJS.ProcessEnv;
  timeoutMs: number;
  /** Test/qualification bound for a close or reap; production uses EVIDENCE_READER_CLOSE_TIMEOUT_MS. */
  closeTimeoutMs?: number;
  /** The build commit already verified for this executable identity. The peer's `ready` must agree exactly. */
  expectedCommit: string;
  /** The complete envelope and the ordered members (2...8) `open` freezes. Caller pre-checks the frame bound. */
  open: { input: object; refs: unknown[] };
}

/** A spawned child whose handshake the caller owns: the caller registers it before awaiting `ready`. */
export interface StartedEvidenceReader {
  readonly session: EvidenceReaderSession;
  ready(): Promise<void>;
}

interface Exit {
  code: number | null;
  signal: NodeJS.Signals | null;
  error?: Error;
}

interface Waiter {
  limit: number;
  deadline: number;
  timer: NodeJS.Timeout;
  resolve: (line: string) => void;
  reject: (error: unknown) => void;
}

const invalidResponse = (detail?: string): ControlError => new ControlError("control-response-invalid", detail);
const refusalPrefix = Buffer.from('{"type":"refused",');
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/** `control-peer-exit`'s `<exit>[:<stderr>]` detail, matching ccloopPort's unary `execFile` mapping byte for byte. */
function peerExitDetail(exit: Exit, stderr: string): string {
  const suffix = stderr.trim();
  if (exit.error !== undefined) return `${exit.signal ?? "null"}: ${exit.error.message}`;
  const status = exit.code === null ? (exit.signal === null ? "null" : exit.signal) : String(exit.code);
  return `${status}${suffix === "" ? "" : `:${suffix}`}`;
}

function refusalError(code: number, stderr: string): ControlError {
  const suffix = stderr.trim();
  return new ControlError("control-peer-exit", `${code}${suffix === "" ? "" : `:${suffix}`}`);
}

/** Exactly these keys, no more and no fewer: a frame that carries anything else is another protocol's answer. */
function exactKeys(value: object, keys: readonly string[]): boolean {
  const actual = Object.keys(value);
  return actual.length === keys.length && keys.every((key) => Object.hasOwn(value, key));
}

function parseReady(line: string): { protocol: 1; commit: string } {
  let value: unknown;
  try { value = JSON.parse(line); } catch { throw invalidResponse("evidence-reader-ready"); }
  if (value === null || typeof value !== "object" || Array.isArray(value)) throw invalidResponse("evidence-reader-ready");
  const frame = value as { type?: unknown; protocol?: unknown; commit?: unknown };
  if (!exactKeys(frame, ["type", "protocol", "commit"])) throw invalidResponse("evidence-reader-ready");
  if (frame.type !== "ready" || frame.protocol !== 1 || typeof frame.commit !== "string" || !/^[a-f0-9]{40}$/.test(frame.commit)) throw invalidResponse("evidence-reader-ready");
  return { protocol: 1, commit: frame.commit };
}

function parseItem(line: string, ordinal: number): { kind: "item"; result: unknown } | { kind: "refused"; code: 1 | 2; stderr: string } {
  let value: unknown;
  try { value = JSON.parse(line); } catch { throw invalidResponse("evidence-reader-frame"); }
  if (value === null || typeof value !== "object" || Array.isArray(value)) throw invalidResponse("evidence-reader-frame");
  const frame = value as { type?: unknown; ordinal?: unknown; result?: unknown; code?: unknown; stderr?: unknown };
  if (frame.ordinal !== ordinal) throw invalidResponse("evidence-reader-ordinal");
  if (frame.type === "item") {
    if (!exactKeys(frame, ["type", "ordinal", "result"])) throw invalidResponse("evidence-reader-frame");
    if (Buffer.byteLength(JSON.stringify(frame.result)) + 1 > LEGACY_RESPONSE_BYTES) throw new ControlError("control-response-too-large");
    return { kind: "item", result: frame.result };
  }
  if (frame.type === "refused") {
    if (!exactKeys(frame, ["type", "ordinal", "code", "stderr"])) throw invalidResponse("evidence-reader-frame");
    if ((frame.code !== 1 && frame.code !== 2) || typeof frame.stderr !== "string" || !frame.stderr.endsWith("\n")) throw invalidResponse("evidence-reader-frame");
    // The absolute buffer bound is the item cap; a refusal has its own stricter cap once the frame is known.
    if (Buffer.byteLength(line) + 1 > EVIDENCE_READER_REFUSAL_BYTES) throw new ControlError("control-response-too-large");
    return { kind: "refused", code: frame.code, stderr: frame.stderr };
  }
  throw invalidResponse("evidence-reader-frame");
}

/**
 * A streaming LF frame reader. Bytes are counted before buffering; a frame over its waiter's bound never reaches a
 * concat or a decode. Only one reply is expected at a time, which is the protocol's own rule: bytes that arrive with no
 * waiter are a protocol violation and are failed, never buffered.
 */
class FrameReader {
  private parts: Buffer[] = [];
  private bytes = 0;
  private waiter: Waiter | null = null;
  private failure: ControlError | null = null;

  constructor(private readonly onViolation: (error: ControlError) => void) {}

  get awaitingReply(): boolean { return this.waiter !== null; }

  next(limit: number, deadline: number): Promise<string> {
    if (this.failure !== null) return Promise.reject(this.failure);
    if (this.waiter !== null) return Promise.reject(new ControlError("control-operation-in-progress"));
    return new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => this.fail(new ControlError("control-peer-timeout")), deadline - performance.now());
      this.waiter = { limit, deadline, timer, resolve, reject };
    });
  }

  push(chunk: Buffer): void {
    let offset = 0;
    while (offset < chunk.length) {
      if (this.failure !== null) return;
      const waiter = this.waiter;
      if (waiter === null) { this.fail(invalidResponse("evidence-reader-unsolicited")); return; }
      const newline = chunk.indexOf(0x0a, offset);
      const end = newline === -1 ? chunk.length : newline;
      const added = end - offset;
      // The peer emits `type` first. Apply the smaller bound as soon as that prefix arrives. A complete frame
      // still checks its decoded discriminator, including a JSON encoding with keys in a different order.
      if (waiter.limit === EVIDENCE_READER_ITEM_BYTES && this.bytes < refusalPrefix.length && this.bytes + added >= refusalPrefix.length) {
        const suffix = chunk.subarray(offset, offset + refusalPrefix.length - this.bytes);
        const prefix = this.bytes === 0 ? suffix : Buffer.concat([...this.parts, suffix], refusalPrefix.length);
        if (prefix.equals(refusalPrefix)) waiter.limit = EVIDENCE_READER_REFUSAL_BYTES;
      }
      // Count before retaining: an over-bound slice is never held.
      if (this.bytes + added + 1 > waiter.limit) { this.fail(new ControlError("control-response-too-large")); return; }
      if (added > 0) { this.parts.push(chunk.subarray(offset, end)); this.bytes += added; }
      if (newline === -1) return;
      const line = Buffer.concat(this.parts, this.bytes);
      this.parts = [];
      this.bytes = 0;
      this.deliver(line);
      offset = newline + 1;
    }
  }

  fail(error: ControlError): void {
    if (this.failure !== null) return;
    this.failure = error;
    this.parts = [];
    this.bytes = 0;
    const waiter = this.waiter;
    if (waiter !== null) {
      this.waiter = null;
      clearTimeout(waiter.timer);
      waiter.reject(error);
    }
    this.onViolation(error);
  }

  private deliver(bytes: Buffer): void {
    const waiter = this.waiter;
    if (waiter === null) { this.fail(invalidResponse("evidence-reader-unsolicited")); return; }
    if (performance.now() >= waiter.deadline) { this.fail(new ControlError("control-peer-timeout")); return; }
    let line: string;
    try { line = decoder.decode(bytes); } catch { this.fail(invalidResponse("evidence-reader-utf8")); return; }
    // Decode succeeded: only now detach the waiter, so a decode failure still settles it through fail().
    this.waiter = null;
    clearTimeout(waiter.timer);
    waiter.resolve(line);
  }
}

class Session implements EvidenceReaderSession {
  private readonly reader = new FrameReader((error) => { this.failure ??= error; this.kill(); });
  private readonly stderrParts: Buffer[] = [];
  private stderrBytes = 0;
  private failure: ControlError | undefined;
  private cancelled: ControlError | undefined;
  private closing: Promise<void> | undefined;
  private readonly exited: Promise<Exit>;
  private readonly closeTimeoutMs: number;

  constructor(private readonly options: OpenEvidenceReaderOptions, private readonly child: ChildProcessWithoutNullStreams, private readonly firstDeadline: number) {
    this.closeTimeoutMs = options.closeTimeoutMs ?? EVIDENCE_READER_CLOSE_TIMEOUT_MS;
    this.exited = new Promise((resolve) => {
      let spawnError: Error | undefined;
      child.once("error", (error) => { spawnError = error; });
      child.once("close", (code, signal) => {
        const exit = { code, signal, error: spawnError };
        // If the close frame already arrived, closeAndReap validates it. Exit without a frame still fails the waiter.
        if ((this.closing === undefined || this.reader.awaitingReply || code !== 0) && this.failure === undefined)
          this.reader.fail(new ControlError("control-peer-exit", peerExitDetail(exit, this.stderrText())));
        resolve(exit);
      });
    });
    child.stdout.on("data", (chunk: Buffer) => this.reader.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => {
      if (this.failure !== undefined) return;
      if (this.stderrBytes + chunk.length > EVIDENCE_READER_STDERR_BYTES) {
        this.reader.fail(new ControlError("control-response-too-large"));
        return;
      }
      this.stderrParts.push(chunk);
      this.stderrBytes += chunk.length;
    });
    // A write error races with peer exit. Wait for the exit so the peer's stderr keeps its original meaning.
    child.stdin.on("error", () => undefined);
  }

  async handshake(): Promise<void> {
    const reply = await this.exchange({ type: "open", protocol: 1, ...this.options.open }, EVIDENCE_READER_REQUEST_BYTES, this.firstDeadline);
    const ready = parseReady(reply);
    if (ready.commit !== this.options.expectedCommit) throw new ControlError("control-binary-invalid", "evidence-reader-identity-mismatch");
  }

  async read(ordinal: number): Promise<unknown> {
    const deadline = ordinal === 0 ? this.firstDeadline : performance.now() + this.options.timeoutMs;
    const frame = parseItem(await this.exchange({ type: "read", ordinal }, EVIDENCE_READER_ITEM_BYTES, deadline), ordinal);
    if (this.cancelled !== undefined) throw this.cancelled;
    if (frame.kind === "refused") throw refusalError(frame.code, frame.stderr);
    return frame.result;
  }

  close(): Promise<void> {
    return this.closing ??= this.closeAndReap();
  }

  private async closeAndReap(): Promise<void> {
    const deadline = performance.now() + this.closeTimeoutMs;
    try {
      const line = await this.exchange({ type: "close" }, EVIDENCE_READER_REQUEST_BYTES, deadline);
      let value: unknown;
      try { value = JSON.parse(line); } catch { throw invalidResponse("evidence-reader-closed"); }
      if (value === null || typeof value !== "object" || !exactKeys(value, ["type"]) || (value as { type?: unknown }).type !== "closed")
        throw invalidResponse("evidence-reader-closed");
      this.child.stdin.end();
      let timer: NodeJS.Timeout | undefined;
      try {
        await Promise.race([this.exited, new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new ControlError("control-peer-timeout")), Math.max(0, deadline - performance.now()));
        })]);
      } finally { clearTimeout(timer); }
      if (this.failure !== undefined) throw this.failure;
    } catch (error) {
      this.kill();
      await this.exited;
      throw error;
    }
  }

  async abort(): Promise<void> {
    // Cancel before signalling, including a frame that has been decoded but has yet to reach its caller.
    this.cancelled ??= new ControlError("panel-draining");
    this.reader.fail(this.cancelled);
    await this.exited;
  }

  private async exchange(frame: object, limit: number, deadline: number): Promise<string> {
    if (this.cancelled !== undefined) throw this.cancelled;
    if (this.failure !== undefined) throw this.failure;
    const line = `${JSON.stringify(frame)}\n`;
    const remaining = deadline - performance.now();
    if (remaining <= 0) {
      const error = new ControlError("control-peer-timeout");
      this.reader.fail(error);
      throw error;
    }
    const reply = this.reader.next(limit, deadline);
    this.child.stdin.write(line);
    const answer = await reply;
    if (this.cancelled !== undefined) throw this.cancelled;
    return answer;
  }

  private stderrText(): string {
    return Buffer.concat(this.stderrParts, this.stderrBytes).toString("utf8");
  }

  private kill(): void {
    if (!this.child.killed && this.child.exitCode === null && this.child.signalCode === null) this.child.kill("SIGKILL");
    // Close our pipe handles too. An exited peer may have left another process with an inherited descriptor.
    this.child.stdin.destroy();
    this.child.stdout.destroy();
    this.child.stderr.destroy();
  }
}

/**
 * Spawns `control evidence-reader --agents <table>` and returns its session before the handshake. The caller registers
 * the child with its lifecycle boundary first, then awaits `ready()`; the first item's budget starts before spawn, so
 * launch and handshake share one absolute deadline with ordinal 0.
 */
export function startEvidenceReaderSession(options: OpenEvidenceReaderOptions): StartedEvidenceReader {
  const firstDeadline = performance.now() + options.timeoutMs;
  let child: ChildProcessWithoutNullStreams;
  try {
    child = spawn(options.binary, ["control", "evidence-reader", "--agents", options.agentsTablePath], { env: options.env, stdio: ["pipe", "pipe", "pipe"] });
  } catch (error) {
    throw new ControlError("control-peer-exit", `spawn:${error instanceof Error ? error.message : String(error)}`);
  }
  const session = new Session(options, child, firstDeadline);
  return { session, ready: () => session.handshake() };
}