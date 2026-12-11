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
export const EVIDENCE_READER_ITEM_BYTES = 16 * 1024 * 1024 + 256;
export const EVIDENCE_READER_REFUSAL_BYTES = 128 * 1024;
/** The unary transport's per-stream bound, kept for the session's stderr. */
const EVIDENCE_READER_STDERR_BYTES = 24 * 1024 * 1024;
/** A close is negotiated and bounded on its own; a peer that never answers is killed and reaped. */
export const EVIDENCE_READER_CLOSE_TIMEOUT_MS = 5_000;

export interface EvidenceReaderSession {
  readonly commit: string;
  /** Sends the next ordinal and answers its legacy result object; throws the mapped refusal or transport failure. */
  read(ordinal: number): Promise<unknown>;
  /** Negotiates `close` and awaits the process exit; a failed negotiation rejects after the process is reaped. */
  close(): Promise<void>;
  /** Kills the process, rejects any pending reply and awaits the exit. */
  abort(): Promise<void>;
}

export interface OpenEvidenceReaderOptions {
  binary: string;
  agentsTablePath: string;
  env: NodeJS.ProcessEnv;
  timeoutMs: number;
  /** The build commit already verified for this executable identity. The peer's `ready` must agree exactly. */
  expectedCommit: string;
  /** The complete envelope and the ordered members (2...8) `open` freezes. Caller pre-checks the frame bound. */
  open: { input: object; refs: unknown[] };
}

interface Exit {
  code: number | null;
  signal: NodeJS.Signals | null;
  error?: Error;
}

interface Waiter {
  limit: number;
  timer: NodeJS.Timeout;
  resolve: (line: string) => void;
  reject: (error: unknown) => void;
}

const invalidResponse = (detail?: string): ControlError => new ControlError("control-response-invalid", detail);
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

function parseReady(line: string): { protocol: 1; commit: string } {
  let value: unknown;
  try { value = JSON.parse(line); } catch { throw invalidResponse("evidence-reader-ready"); }
  if (value === null || typeof value !== "object" || Array.isArray(value)) throw invalidResponse("evidence-reader-ready");
  const frame = value as { type?: unknown; protocol?: unknown; commit?: unknown };
  if (frame.type !== "ready" || frame.protocol !== 1 || typeof frame.commit !== "string" || !/^[a-f0-9]{40}$/.test(frame.commit)) throw invalidResponse("evidence-reader-ready");
  return { protocol: 1, commit: frame.commit };
}

function parseItem(line: string, ordinal: number): { kind: "item"; result: unknown } | { kind: "refused"; code: 1 | 2; stderr: string } {
  let value: unknown;
  try { value = JSON.parse(line); } catch { throw invalidResponse("evidence-reader-frame"); }
  if (value === null || typeof value !== "object" || Array.isArray(value)) throw invalidResponse("evidence-reader-frame");
  const frame = value as { type?: unknown; ordinal?: unknown; result?: unknown; code?: unknown; stderr?: unknown };
  if (frame.ordinal !== ordinal) throw invalidResponse("evidence-reader-ordinal");
  if (frame.type === "item") return { kind: "item", result: frame.result };
  if (frame.type === "refused" && (frame.code === 1 || frame.code === 2) && typeof frame.stderr === "string") {
    if (Buffer.byteLength(line) + 1 > EVIDENCE_READER_REFUSAL_BYTES) throw new ControlError("control-response-too-large");
    return { kind: "refused", code: frame.code, stderr: frame.stderr };
  }
  throw invalidResponse("evidence-reader-frame");
}

/**
 * A streaming LF frame reader. Bytes are counted before buffering; a frame over its waiter's bound never reaches a
 * concat or a decode. Only one reply is expected at a time, which is the protocol's own rule.
 */
class FrameReader {
  private parts: Buffer[] = [];
  private bytes = 0;
  private waiter: Waiter | null = null;
  private failure: ControlError | null = null;

  constructor(private readonly onViolation: (error: ControlError) => void) {}

  next(limit: number, timeoutMs: number): Promise<string> {
    if (this.failure !== null) return Promise.reject(this.failure);
    if (this.waiter !== null) return Promise.reject(new ControlError("control-operation-in-progress"));
    return new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => this.fail(new ControlError("control-peer-timeout")), timeoutMs);
      this.waiter = { limit, timer, resolve, reject };
    });
  }

  push(chunk: Buffer): void {
    let offset = 0;
    while (offset < chunk.length) {
      const newline = chunk.indexOf(0x0a, offset);
      const end = newline === -1 ? chunk.length : newline;
      if (end > offset) { this.parts.push(chunk.subarray(offset, end)); this.bytes += end - offset; }
      const limit = this.waiter?.limit ?? EVIDENCE_READER_ITEM_BYTES;
      if (this.bytes + 1 > limit) { this.fail(new ControlError("control-response-too-large")); return; }
      if (newline === -1) return;
      const line = Buffer.concat(this.parts, this.bytes);
      this.parts = [];
      this.bytes = 0;
      this.deliver(line);
      offset = newline + 1;
    }
  }

  fail(error: ControlError): void {
    if (this.failure === null) this.failure = error;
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
    this.waiter = null;
    clearTimeout(waiter.timer);
    let line: string;
    try { line = decoder.decode(bytes); } catch { this.fail(invalidResponse("evidence-reader-utf8")); return; }
    waiter.resolve(line);
  }
}

class Session implements EvidenceReaderSession {
  commit = "";
  private readonly child: ChildProcessWithoutNullStreams;
  private readonly exited: Promise<Exit>;
  private readonly firstDeadline: number;
  private readonly reader = new FrameReader((error) => { this.failure ??= error; this.kill(); });
  private readonly stderrParts: Buffer[] = [];
  private stderrBytes = 0;
  private failure: ControlError | null = null;
  private closed = false;

  constructor(private readonly options: OpenEvidenceReaderOptions, child: ChildProcessWithoutNullStreams, exited: Promise<Exit>) {
    this.child = child;
    this.exited = exited;
    this.firstDeadline = Date.now() + options.timeoutMs;
    child.stdout.on("data", (chunk: Buffer) => this.reader.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => {
      this.stderrBytes += chunk.length;
      if (this.stderrBytes > EVIDENCE_READER_STDERR_BYTES) { this.reader.fail(new ControlError("control-response-too-large")); return; }
      this.stderrParts.push(chunk);
    });
    // An EPIPE on a child that died is reported by the exit path, which the caller sees through its pending read.
    child.stdin.on("error", () => undefined);
    void exited.then((exit) => this.onExit(exit));
  }

  async handshake(): Promise<string> {
    const line = `${JSON.stringify({ type: "open", protocol: 1, input: this.options.open.input, refs: this.options.open.refs })}\n`;
    const reply = this.reader.next(EVIDENCE_READER_REQUEST_BYTES, this.options.timeoutMs);
    reply.catch(() => undefined);
    await this.send(line);
    const ready = parseReady(await reply);
    if (ready.commit !== this.options.expectedCommit) throw new ControlError("control-binary-invalid", "evidence-reader-identity-mismatch");
    this.commit = ready.commit;
    return ready.commit;
  }

  async read(ordinal: number): Promise<unknown> {
    if (this.failure !== null) throw this.failure;
    const budget = ordinal === 0 ? Math.max(1, this.firstDeadline - Date.now()) : this.options.timeoutMs;
    const reply = this.reader.next(EVIDENCE_READER_ITEM_BYTES, budget);
    reply.catch(() => undefined);
    await this.send(`${JSON.stringify({ type: "read", ordinal })}\n`);
    const frame = parseItem(await reply, ordinal);
    if (frame.kind === "refused") throw refusalError(frame.code, frame.stderr);
    return frame.result;
  }

  async close(): Promise<void> {
    if (this.closed) { await this.reap(); return; }
    this.closed = true;
    if (this.failure !== null) { this.kill(); await this.reap(); return; }
    try {
      const reply = this.reader.next(EVIDENCE_READER_REQUEST_BYTES, EVIDENCE_READER_CLOSE_TIMEOUT_MS);
      reply.catch(() => undefined);
      await this.send(`${JSON.stringify({ type: "close" })}\n`);
      let value: unknown;
      try { value = JSON.parse(await reply); } catch { throw invalidResponse("evidence-reader-closed"); }
      if (value === null || typeof value !== "object" || (value as { type?: unknown }).type !== "closed") throw invalidResponse("evidence-reader-closed");
      const exit = await this.reap();
      if (exit.code !== 0 && exit.code !== null) throw new ControlError("control-peer-exit", peerExitDetail(exit, this.stderrText()));
    } catch (error) {
      this.kill();
      await this.reap();
      throw error;
    }
  }

  async abort(): Promise<void> {
    this.closed = true;
    this.kill();
    await this.reap();
  }

  private async send(line: string): Promise<void> {
    try { await this.write(line); }
    catch (error) {
      const failure = error instanceof ControlError ? error : new ControlError("control-peer-exit", error instanceof Error ? error.message : String(error));
      // A failed write leaves a reply waiter behind; fail it here so its timer cannot outlive the request.
      this.reader.fail(failure);
      throw failure;
    }
  }

  private async write(line: string): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      this.child.stdin.write(line, (error) => error === null || error === undefined ? resolve() : reject(new ControlError("control-peer-exit", `write:${error.message}`)));
    });
  }

  private stderrText(): string {
    return Buffer.concat(this.stderrParts, this.stderrBytes).toString("utf8");
  }

  private onExit(exit: Exit): void {
    // A line already delivered by the data handlers won; this only fails a reply still outstanding.
    this.reader.fail(new ControlError("control-peer-exit", peerExitDetail(exit, this.stderrText())));
  }

  private async reap(): Promise<Exit> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<"timeout">((resolve) => { timer = setTimeout(() => resolve("timeout"), EVIDENCE_READER_CLOSE_TIMEOUT_MS); });
    const outcome = await Promise.race([this.exited, timeout]);
    if (timer !== undefined) clearTimeout(timer);
    if (outcome === "timeout") {
      this.kill();
      return await this.exited;
    }
    return outcome;
  }

  private kill(): void {
    if (!this.child.killed) this.child.kill("SIGKILL");
  }
}

/**
 * Spawns `control evidence-reader --agents <table>`, sends one `open` and waits for `ready`. The first item's budget
 * starts here, so it includes spawn and handshake; later items get their own fresh budget.
 */
export async function openEvidenceReaderSession(options: OpenEvidenceReaderOptions): Promise<EvidenceReaderSession> {
  let child: ChildProcessWithoutNullStreams;
  try {
    child = spawn(options.binary, ["control", "evidence-reader", "--agents", options.agentsTablePath], { env: options.env, stdio: ["pipe", "pipe", "pipe"] });
  } catch (error) {
    throw new ControlError("control-peer-exit", `spawn:${error instanceof Error ? error.message : String(error)}`);
  }
  const exited = new Promise<Exit>((resolve) => {
    let settled = false;
    const finish = (exit: Exit) => { if (!settled) { settled = true; resolve(exit); } };
    child.once("close", (code, signal) => finish({ code, signal }));
    child.once("error", (error) => finish({ code: null, signal: null, error }));
  });
  const session = new Session(options, child, exited);
  try {
    await session.handshake();
  } catch (error) {
    await session.abort();
    throw error;
  }
  return session;
}