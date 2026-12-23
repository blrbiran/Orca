import { z } from "zod";
import {
  CCMEM_TASK_GOAL_MAX_BYTES, ccmemExportMaxBytes, consumeMemoryExport, memoryExportFailure, rankedMemoryGoalError,
} from "./bundle.js";

// The builder binds this to the bundled module's byte digest.
declare const ORCA_MEMORY_EVALUATOR_REVISION: string;

const requestSchema = z.object({
  id: z.number().int().safe(),
  ranked: z.boolean(),
  goal: z.string().optional(),
  export: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("stdout"), base64: z.string() }).strict(),
    z.object({ kind: z.literal("unavailable"), code: z.union([z.literal(1), z.literal("ERR_CHILD_PROCESS_STDIO_MAXBUFFER")]).optional() }).strict(),
  ]),
}).strict();
const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function frameMaxBytes(ranked: boolean): number {
  // Base64 round-up, worst-case JSON escaping of a legal goal, and structural headroom (including cap + LF).
  return 4 * Math.ceil(ccmemExportMaxBytes(ranked) / 3) + 6 * CCMEM_TASK_GOAL_MAX_BYTES + 256;
}

function decodeStdout(base64: string): Buffer {
  const padding = base64.endsWith("==") ? 2 : base64.endsWith("=") ? 1 : 0;
  const data = base64.slice(0, base64.length - padding);
  if (base64.length % 4 !== 0 || /[^A-Za-z0-9+/]/.test(data)
    || (padding > 0 && (alphabet.indexOf(data.at(-1)!) & (padding === 2 ? 15 : 3)) !== 0)) {
    throw new Error("invalid base64");
  }
  return Buffer.from(base64, "base64");
}

function answer(frame: Buffer, lastId: number) {
  const { id, ranked, goal, export: transport } = requestSchema.parse(JSON.parse(utf8.decode(frame)));
  if (id <= lastId || frame.length > frameMaxBytes(ranked)) throw new Error("invalid request sequence or size");
  const stdout = transport.kind === "stdout" ? decodeStdout(transport.base64) : undefined;
  const outcome = (ranked ? rankedMemoryGoalError(goal) : undefined)
    ?? (transport.kind === "stdout" ? consumeMemoryExport(stdout!, ranked)
      : memoryExportFailure(ranked, transport.code === undefined ? undefined : { code: transport.code }));
  const { bundle, error, none } = outcome;
  if (bundle) return { id, state: "delivered", ids: bundle.ids, tokens: bundle.tokens, bytes: Buffer.byteLength(bundle.text) };
  return { id, state: error === undefined ? "none" : "error", ids: [], tokens: 0, bytes: 0, reason: error ?? none };
}

function writeFrame(value: object): Promise<void> {
  return new Promise((resolve, reject) => {
    process.stdout.write(JSON.stringify(value) + "\n", (error) => error ? reject(error) : resolve());
  });
}

async function run(): Promise<void> {
  await writeFrame({ schema: "orca-memory-evaluator-v1", revision: ORCA_MEMORY_EVALUATOR_REVISION });
  let lastId = Number.NEGATIVE_INFINITY;
  let parts: Buffer[] = [];
  let size = 0;
  // The mode is inside JSON. Enforce the outer default cap before buffering and the smaller ranked cap after decoding.
  const max = frameMaxBytes(false);
  for await (const chunk of process.stdin as AsyncIterable<Buffer>) {
    let start = 0;
    while (start < chunk.length) {
      const newline = chunk.indexOf(0x0a, start);
      const end = newline === -1 ? chunk.length : newline;
      size += end - start;
      if (size > max) throw new Error("oversized frame");
      parts.push(chunk.subarray(start, end));
      if (newline === -1) break;
      const result = answer(parts.length === 1 ? parts[0]! : Buffer.concat(parts, size), lastId);
      lastId = result.id;
      parts = [];
      size = 0;
      await writeFrame(result);
      start = end + 1;
    }
  }
  if (size !== 0) throw new Error("unterminated frame");
}

try {
  await run();
} catch {
  // Parser and validation errors may include input data. Keep diagnostics fixed.
  process.stderr.write("invalid Orca memory evaluator request\n");
  process.exitCode = 1;
}
