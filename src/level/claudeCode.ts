import type { NoReading, Reading } from "./types.js";

const USAGE_FIELDS = ["input_tokens", "cache_read_input_tokens", "cache_creation_input_tokens", "output_tokens"] as const;
const ONE_MILLION_SUFFIX = "[1m]";
const NEWLINE = 0x0a;
// Claude Code writes attachment rows as {"type":"attachment",...,"attachment":{"type":"model",...}} (measured).
const MODEL_MARKER = Buffer.from('"type":"model"');

/**
 * D spec 2.1 and 9. The prompt size of the last main-chain call, from the transcript Claude Code writes.
 * The window comes from the last model attachment: `message.model` does not tell the 1M variant apart
 * (measured), `attachment.identity.modelId` does. Anything the adapter cannot account for is a NoReading, never a zero.
 *
 * Spec 2026-12-20-dev-checkpoints-outside-repo D6: read from the end, because the hook runs on every tool call and a
 * whole-file parse made a session pay quadratically (31 MB: ~120 ms a call). Only the lines it needs are parsed: the
 * last usage row, walking back line by line, and the last model attachment, found by its byte marker. Each parsed line
 * is checked as before; a line that is not parsed is not checked (stated in the spec).
 */
export function readClaudeCodeTranscript(
  text: Buffer | string,
  sessionRef: string,
  windows: Record<string, number>,
): Reading | NoReading {
  const none = (reason: string): NoReading => ({ kind: "no-reading", runtime: "claude-code", sessionRef, reason });
  const buf = typeof text === "string" ? Buffer.from(text, "utf8") : text;

  // Buffer.lastIndexOf takes a negative offset as counted from the end, so offset 0 is handled here.
  const lineStart = (end: number): number => (end === 0 ? 0 : buf.lastIndexOf(NEWLINE, end - 1) + 1);
  // Line numbers for messages only: counted on the error path, so a reading never pays for them.
  const lineNo = (start: number): number => {
    let n = 1;
    for (let i = buf.indexOf(NEWLINE); i !== -1 && i < start; i = buf.indexOf(NEWLINE, i + 1)) n += 1;
    return n;
  };
  const parse = (start: number, end: number): { row: any } | { error: string } => {
    let row: any;
    try {
      row = JSON.parse(buf.toString("utf8", start, end));
    } catch {
      return { error: "is not JSON" };
    }
    if (typeof row !== "object" || row === null) return { error: "is not an object" };
    if (typeof row.sessionId === "string" && row.sessionId !== sessionRef) return { error: `belongs to session ${row.sessionId}, not ${sessionRef}` };
    return { row };
  };

  // The last main-chain call with usage, walking back one line at a time. `end` is the exclusive end of a line's text.
  let last: { prompt: number; output: number; at: string } | undefined;
  let end = buf.length;
  // The runtime appends while we read: a final segment with no newline after it may be torn, and is then skipped.
  let mayBeTorn = end > 0 && buf[end - 1] !== NEWLINE;
  if (!mayBeTorn && end > 0) end -= 1;
  for (;;) {
    const start = lineStart(end);
    if (end > start && buf.toString("utf8", start, end).trim() !== "") {
      const parsed = parse(start, end);
      if ("error" in parsed) {
        if (!mayBeTorn) return none(`transcript line ${lineNo(start)} ${parsed.error}`);
      } else {
        const row = parsed.row;
        const usage = row.type === "assistant" && row.isSidechain !== true ? row.message?.usage : undefined;
        // Measured: rows the runtime synthesizes carry an all-zero usage and are not a model call.
        if (usage !== undefined && usage !== null && row.message.model !== "<synthetic>") {
          for (const field of USAGE_FIELDS) {
            const value = usage[field];
            if (!Number.isInteger(value) || value < 0) return none(`usage on line ${lineNo(start)} lacks a count for ${field}`);
          }
          if (typeof row.timestamp !== "string") return none(`usage on line ${lineNo(start)} has no timestamp`);
          last = {
            prompt: usage.input_tokens + usage.cache_read_input_tokens + usage.cache_creation_input_tokens,
            output: usage.output_tokens,
            at: row.timestamp,
          };
          break;
        }
      }
    }
    mayBeTorn = false;
    if (start === 0) break;
    end = start - 1;
  }
  if (last === undefined) return none("no main-chain call with usage yet");

  // The last model attachment: each marker hit's line must really be one; a hit inside another row is passed over.
  let modelId: string | undefined;
  let hit = buf.lastIndexOf(MODEL_MARKER);
  while (hit !== -1) {
    const start = lineStart(hit);
    let lineEnd = buf.indexOf(NEWLINE, hit);
    if (lineEnd === -1) lineEnd = buf.length;
    const parsed = parse(start, lineEnd);
    const row = "error" in parsed ? null : parsed.row;
    if (row === null || row.type !== "attachment" || row.attachment?.type !== "model") {
      // Not an attachment row (the marker inside a tool result, or a torn line): search before this line.
      hit = start === 0 ? -1 : buf.lastIndexOf(MODEL_MARKER, start - 1);
      continue;
    }
    const id = row.attachment.identity?.modelId;
    if (typeof id !== "string" || id === "") return none(`model attachment on line ${lineNo(start)} has no identity.modelId`);
    modelId = id;
    break;
  }
  if (modelId === undefined) return none("no model attachment in transcript");
  const windowTokens = modelId.endsWith(ONE_MILLION_SUFFIX) ? 1_000_000 : windows[modelId];
  if (windowTokens === undefined) {
    return none(`no window size known for model ${modelId}; add it to the windows of the person's level.json (ORCA_DEV_DIR, default ~/.orca/dev)`);
  }
  return {
    kind: "reading",
    runtime: "claude-code",
    sessionRef,
    promptTokens: last.prompt,
    outputTokens: last.output,
    windowTokens,
    observedAt: last.at,
  };
}
