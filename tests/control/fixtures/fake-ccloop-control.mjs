#!/usr/bin/env node
import { createHash } from "node:crypto";
import { appendFile, readFile, writeFile } from "node:fs/promises";

// Rewritten for agent selection (2026-09-26, human ruling: "同意修改几个仓库的现有test"): this stand-in speaks the wire
// of agent selection spec §4.5/§4.6/§5 -- `control <method> --agents <table>` (the retired `--adapter` form is
// refused by name, as ccloop refuses it), envelope protocol 2 with `claim.agent`, and capabilities protocol 3: the
// table view for `{agent: null}`, one selection's resolution for `{agent: partial}` (requested fields echoed, the
// fixture's defaults for the rest). Its own knobs live in the file passed as the table: it never parses a real one.
// Exit codes and stderr follow real ccloop's `control` (plan P15, ccloop T5): a named refusal -- an agent error or a
// protocol refusal -- exits 2 with `<code>[: <detail>]` on stderr; a bad argv (or any unnamed failure) exits 1.
// Human ruling S6 (2026-09-27, session f341f05f) ERRATUM: where the paragraph above says envelope protocol 2, the
// stand-in now speaks envelope protocol 3, whose work is tagged `loop` or `single-call` (single-call estimate spec §4.1).
const [control, method, agentsFlag, tablePath, ...rest] = process.argv.slice(2);
if (control !== "control" || agentsFlag !== "--agents" || tablePath === undefined || rest.length > 0) {
  process.stderr.write("control-command-invalid\n"); process.exit(1);
}
const config = JSON.parse(await readFile(tablePath, "utf8"));
const COMMIT = config.commit ?? "a".repeat(40);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
// #644 S14-2: protocol-1 evidence reader. One process owns one report's ordered members; each request/reply is one LF
// terminated JSON frame. The knobs below are the fixture's only additions and never change the unary wire.
async function runReaderSession() {
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let buffer = Buffer.alloc(0), scope = null, next = 0, refused = false;
  const reply = (value) => process.stdout.write(`${JSON.stringify(value)}\n`);
  const invalid = (line) => { process.stderr.write(`${line}\n`); process.exit(1); };
  process.stderr.on("error", () => undefined);
  const writeOut = (buffer) => new Promise((resolve) => process.stdout.write(buffer, () => resolve()));
  async function emit(line, ordinal) {
    const buffer = Buffer.from(line + (config.readerDuplicateAt === ordinal ? line : "") + (config.readerTrailingAt === ordinal ? "{" : ""));
    if (config.readerFragmented === true) {
      const middle = Math.floor(buffer.length / 2);
      process.stdout.write(buffer.subarray(0, middle));
      await sleep(5);
      await writeOut(buffer.subarray(middle));
    } else if (config.readerSplitMultibyte === true) {
      const at = buffer.indexOf(Buffer.from("中"));
      const split = at >= 0 ? at + 1 : Math.floor(buffer.length / 2);
      process.stdout.write(buffer.subarray(0, split));
      await sleep(5);
      await writeOut(buffer.subarray(split));
    } else {
      await writeOut(buffer);
    }

  }
  async function record(frame, raw) {
    if (config.recordAll) await appendFile(config.record, JSON.stringify({ argv: process.argv.slice(2), stdin: raw, pid: process.pid }) + "\n", { mode: 0o600 });
  }
  for await (const chunk of process.stdin) {
    buffer = Buffer.concat([buffer, chunk]);
    for (;;) {
      const newline = buffer.indexOf(0x0a);
      if (newline < 0) break;
      const raw = buffer.subarray(0, newline).toString("utf8");
      buffer = buffer.subarray(newline + 1);
      let frame;
      try { frame = JSON.parse(decoder.decode(Buffer.from(raw))); } catch { invalid("control-evidence-reader-frame-invalid"); }
      await record(frame, raw);
      if (scope === null) {
        if (frame.type !== "open" || frame.protocol !== 1 || frame.input === null || typeof frame.input !== "object" || !Array.isArray(frame.refs) || frame.refs.length < 2 || frame.refs.length > 8) invalid("control-evidence-reader-frame-invalid");
        if (config.readerOpenDelayMs !== undefined) await sleep(config.readerOpenDelayMs);
        scope = frame;
        reply({ type: "ready", protocol: 1, commit: config.readerCommit ?? COMMIT, ...(config.readerReadyExtra ?? {}) });
        if (config.readerExitAfterReady === true) process.exit(config.readerExitCode ?? 1);
        continue;
      }
      if (frame.type === "close") {
        reply({ type: "closed" });
        if (config.readerCloseDelayMs !== undefined) await sleep(config.readerCloseDelayMs);
        process.exit(config.readerCloseExitCode ?? 0);
      }
      if (frame.type !== "read" || !Number.isInteger(frame.ordinal) || frame.ordinal !== next || refused || frame.ordinal >= scope.refs.length) invalid("control-evidence-reader-frame-invalid");
      const ordinal = frame.ordinal;
      if (config.readerStderrAt === ordinal) {
        const bytes = config.readerStderrBytes ?? 24 * 1024 * 1024 + 1;
        await new Promise((resolve) => process.stderr.write("e".repeat(bytes), () => resolve()));
      }
      if (config.readerInvalidUtf8At === ordinal) { await writeOut(Buffer.from([0xff, 0x0a])); await sleep(10_000); continue; }
      if (config.readerRefuseAt === ordinal) {
        const refusedFrame = { type: "refused", ordinal, code: config.readerRefuseCode ?? 2, stderr: config.readerRefuseStderr ?? "control-evidence-hash-mismatch\n", ...(config.readerRefusedExtra ?? {}) };
        const line = `${JSON.stringify(refusedFrame)}\n`;
        if (config.readerStallRefusalAt === ordinal) {
          await writeOut(line.slice(0, -1));
          await sleep(10_000);
        }
        await emit(line, ordinal);
        refused = true;
        continue;
      }
      if (config.readerExitAt === ordinal) process.exit(config.readerExitCode ?? 1);
      if (config.readerSlowAt === ordinal) await sleep(config.readerSlowMs ?? 500);
      const ref = scope.refs[ordinal] ?? {};
      const base64 = config.readerEncodedResultBytes === undefined ? Buffer.from(config.evidence ?? "evidence").toString("base64") : "A".repeat(config.readerEncodedResultBytes - Buffer.byteLength(JSON.stringify({ ...ref, base64: "" })) - 1);
      const result = { artifactId: ref.artifactId, hash: config.readerBadHash === true ? "0".repeat(64) : ref.hash, base64 };
      let line = `${JSON.stringify({ type: "item", ordinal, result, ...(config.readerItemExtra ?? {}) })}\n`;
      if (config.readerPadItemBytes !== undefined && Buffer.byteLength(line) < config.readerPadItemBytes) {
        line = `${line.slice(0, -1)}${" ".repeat(config.readerPadItemBytes - Buffer.byteLength(line))}\n`;
      }
      await emit(line, ordinal);
      next += 1;
      if (config.readerExitAfterOrdinal === ordinal) process.exit(0);
    }
  }
  invalid("control-evidence-reader-unexpected-eof");
}
if (method === "evidence-reader") {
  await runReaderSession();
  process.exit(0);
}
let stdin = "";
for await (const chunk of process.stdin) stdin += chunk;
if (config.recordAll) await appendFile(config.record, JSON.stringify({ argv: process.argv.slice(2), stdin }) + "\n", { mode: 0o600 });
else if (config.record) await writeFile(config.record, JSON.stringify({ argv: process.argv.slice(2), stdin }));
// Tester #439: opt-in, so every other record keeps its shape -- the receipt timeout this process was started with.
if (config.recordEnv) await writeFile(config.recordEnv, JSON.stringify({ receiptTimeout: process.env.CCLOOP_WORKER_RECEIPT_TIMEOUT_MS ?? null }));
if (config.mode === "exit2") { process.stderr.write("remote-refusal\n"); process.exit(2); }
if (config.refuse) { process.stderr.write(`${config.refuse}\n`); process.exit(2); }
if (config.fail) { process.stderr.write(`${config.fail}\n`); process.exit(1); }
if (config.mode === "bad-json") { process.stdout.write("not-json\n"); process.exit(0); }
if (config.mode === "oversized") { await new Promise(resolve=>process.stdout.write(JSON.stringify({blob:"x".repeat(25 * 1024 * 1024)})+"\n",resolve)); process.exit(0); }
const payload = JSON.parse(stdin || "{}");
const view = { usageObservation:"phase-end",budgetEnforcement:"soft",contextObservation:"unavailable",handoffControl:"durable",handoffExecution:"mechanical-in-run-v1",contextWindowTokens:null,requestBoundProof:null };
const defaults = { agent:"codex",model:"fixture-model",contextWindow:"agent-default" };
const refuse = (code) => { process.stderr.write(`${code}\n`); process.exit(2); };
// Real ccloop refuses any envelope that is not protocol 2 by name, and a protocol-2 one without a selection as invalid.
// Human ruling S6 (2026-09-27, session f341f05f) ERRATUM: real ccloop now refuses any envelope that is not protocol 3
// by name, and one without a selection or a known work kind as invalid.
const envelopeOk = (input) => { if (input?.protocol !== 3 && !(input?.protocol === 4 && config.features?.tokenPolicy === "optional-v1")) refuse("control-protocol-unsupported"); if (input.work?.kind !== "loop" && input.work?.kind !== "single-call") refuse("control-request-invalid"); if (input.claim?.agent === undefined) refuse("control-request-invalid"); return true; };
let value;
if (method === "features") {
 if (config.featuresUnsupported || !config.features) refuse("control-command-invalid");
 value = config.features;
}
// #644 S14-2: the release capability probe. `readerUnsupported` is an older peer, whose unknown method exits 1.
else if (method === "evidence-reader-capability") {
 if (config.readerProbeDelayMs !== undefined) await sleep(config.readerProbeDelayMs);
 if (config.readerUnsupported === true) { process.stderr.write(config.readerUnsupportedStderr ?? "control-command-invalid\n"); process.exit(config.readerUnsupportedExit ?? 1); }
 if (Object.keys(payload).length !== 0) refuse("control-request-invalid");
 value = { protocol: 1, commit: config.readerCapabilityCommit ?? COMMIT };
}
else if (method === "capabilities") {
  // Capabilities v3 requires the `agent` key (null for the table view); `{}` is refused as real ccloop refuses it.
  if (!Object.hasOwn(payload, "agent")) refuse("control-request-invalid");
  if (config.mode === "protocol-2") value = { protocol:2,...view };
  else if (payload.agent === null) value = { protocol:3,installations:config.installations ?? [{ id:"codex",kind:"codex",defaults:{model:"fixture-model",contextWindow:"agent-default"},contextOptions:["agent-default"],version:"0.0.0-fixture" }] };
  else {
    const selection = { ...defaults, ...payload.agent };
    if (config.mode === "rewrite-model") selection.model = "rewritten-model";
    value = { protocol:3,selection,configHash:config.configHash ?? "d".repeat(64),timeoutMs:120000,killGraceMs:5000,capabilities:config.capabilities ?? view, ...(config.omitSingleCall ? {} : { singleCallExecution: config.singleCallExecution ?? null }), ...(config.resolutionExtra ?? {}) };
  }
}
else if (method === "accept" || method === "inspect") {
  envelopeOk(payload);
  value = { kind:"accepted",executionId:"execution-1",configHash:payload.claim.configHash };
}
else if (["handoff", "collect", "read-evidence"].includes(method) && !envelopeOk(payload.input)) throw new Error("unreachable");
else if (method === "handoff") value = { kind:"latched",requestId:payload.request.requestId };
// Tester follow-up G spec §2.1 (ccloop live-ceiling spec): the method answers the ceiling it stored; `refuse` names a refusal.
else if (method === "live-ceiling") { envelopeOk(payload.input); value = { revision:payload.ceiling.revision,tokens:payload.ceiling.tokens }; }
// Labels and progress plan Task 5 (finding F3): an optional `progress` knob; absent, the answer is byte for byte what it was.
// Reported-decisions spec 2026-10-20 §6: optional `decisions` and `debug` knobs, the same way; `collectExtra` adds
// arbitrary top-level keys so a test can show the strict parser refuses an unknown one.
else if (method === "collect") value = { events:config.collectRefs?config.collectRefs.map((source,index)=>({runId:payload.input.claim.runId,generation:payload.input.claim.generation,eventSeq:index+1,bucket:"work",cumulative:null,source})):config.collectRef?[{runId:payload.input.claim.runId,generation:payload.input.claim.generation,eventSeq:1,bucket:"work",cumulative:null,source:config.collectRef}]:[],candidate:config.candidate??null,terminal:config.terminal??null,...(config.progress !== undefined ? { progress:config.progress } : {}),...(config.decisions !== undefined ? { decisions:config.decisions } : {}),...(config.debug !== undefined ? { debug:config.debug } : {}),...(config.collectExtra ?? {}) };
else if (method === "read-evidence") {
  const bytes = Buffer.from(config.evidence ?? "evidence");
  value = { artifactId:payload.ref.artifactId,hash:config.badHash ? "0".repeat(64) : createHash("sha256").update(bytes).digest("hex"),base64:bytes.toString("base64") };
}
// Task 13 review Minor (Task 14 ruling): a `models` answer for the requested installation, or for `config.modelsInstallation`
// when the knob names another one -- which the port must refuse as not this request's answer.
else if (method === "models") value = { schema:"ccloop-models-v1",installation:config.modelsInstallation ?? payload.installation,kind:"codex",source:"probe",observedAt:"2026-10-16T00:00:00.000Z",models:[{ model:"fixture-model",contextWindowTokens:272000,maxOutputTokens:null,singleCallExecution:"v1-soft" }] };
else if (config.readerUnsupported === true) { process.stderr.write("control-command-invalid\n"); process.exit(1); }
else throw new Error(`unexpected method ${control} ${method} ${agentsFlag}`);
process.stdout.write(`${JSON.stringify(value)}\n`);
