import { z } from 'zod';
import { isAbsolute } from 'node:path';
import { artifactSchema, idSchema } from './schema.js';
export const MAX_TASK_RESULT_FILES = 64;
export const MAX_TASK_RESULT_FILE_BYTES = 1048576;
export const MAX_TASK_RESULT_PREVIEW_BYTES = 131072;
export const MAX_TASK_RESULT_EVIDENCE_BYTES = 16 * 1024 * 1024;
export const TASK_RESULT_RPC_TIMEOUT_MS = 1000;
export const TASK_RESULT_FLUSH_TIMEOUT_MS = 67000;
export const TASK_RESULT_SOURCE_EXCLUSIONS = ['control/task-result-evidence', 'run/task-result-captures'];
export class TaskResultUnsupportedError extends Error {
    constructor() { super('task-results-unsupported'); }
}
export function safeTaskResultPath(path: string): boolean {
    return path.length > 0 && path.length <= 1024 && !/[\\\0:]/.test(path) && !isAbsolute(path) && path.split('/').every(part => part !== '' && part !== '.' && part !== '..');
}
export const TASK_RESULT_MANIFEST_SCHEMA = "ccloop-task-result-manifest-v1";
export const TASK_RESULT_COLLECTION_SCHEMA = "ccloop-task-results-v1";
export const TASK_RESULT_VERIFICATION_STARTED_SCHEMA = "ccloop-task-result-verification-started-v1";
export const TASK_RESULT_VERIFICATION_NOT_RUN_SCHEMA = "ccloop-task-result-verification-not-run-v1";
const safe = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER), positive = safe.refine(n => n > 0), hash = z.string().regex(/^[a-f0-9]{64}$/);
export const taskResultIdentitySchema = z.object({
    groupId: idSchema, workItemId: idSchema, taskId: idSchema.nullable(), runId: idSchema, generation: positive, graphVersion: safe, targetVersion: safe, executionId: idSchema, envelopeHash: hash
}).strict();
export const taskResultVerificationStartedSchema = z.object({
    schema: z.literal(TASK_RESULT_VERIFICATION_STARTED_SCHEMA),
    attempt: positive,
    status: z.literal("in-progress"),
}).strict();
export const taskResultVerificationNotRunSchema = z.object({schema:z.literal(TASK_RESULT_VERIFICATION_NOT_RUN_SCHEMA),attempt:positive,status:z.literal('not-run')}).strict();
export type TaskResultIdentityV1 = z.infer<typeof taskResultIdentitySchema>;
export const taskResultOutputSchema = z.object({
    id: idSchema, path: z.string().max(1024), label: z.string().max(256), origin: z.enum(["reported", "changed"]), status: z.enum(["available", "missing", "deleted", "symlink", "binary", "too-large", "changed", "unsafe", "unavailable"]), byteLength: safe.max(MAX_TASK_RESULT_FILE_BYTES).nullable(), ref: artifactSchema.nullable()
}).strict().refine(o => (o.status === "available" || o.status === "binary") ? o.ref !== null && o.byteLength !== null : o.ref === null && o.byteLength === null);
export const taskResultManifestSchema = z.object({
    schema: z.literal(TASK_RESULT_MANIFEST_SCHEMA), identity: taskResultIdentitySchema, attempt: positive, revision: positive, stage: z.enum(["execution", "verification"]), explanation: z.object({
        status: z.enum(["missing", "invalid", "available"]), reason: z.string().max(256).nullable(), ref: artifactSchema.nullable()
    }).strict(), executionRef: artifactSchema.nullable(), verificationRef: artifactSchema.nullable(), outputs: z.array(taskResultOutputSchema).max(MAX_TASK_RESULT_FILES)
}).strict().refine(m => m.stage !== "execution" || m.verificationRef === null).refine(m => new Set(m.outputs.map(o => o.id)).size === m.outputs.length);
export type TaskResultManifestV1 = z.infer<typeof taskResultManifestSchema>;
const observationSchema = z.object({
    revision: positive, ref: artifactSchema
}).strict();
export const taskResultCollectionSchema = z.object({
    schema: z.literal(TASK_RESULT_COLLECTION_SCHEMA), identity: taskResultIdentitySchema, currentAttempt: safe, revision: safe, manifests: z.array(observationSchema).max(64), nextRevision: safe
}).strict().refine(c => c.nextRevision <= c.revision && c.manifests.every((m, i) => m.revision <= c.nextRevision && (i === 0 || c.manifests[i - 1]!.revision < m.revision)));
export type TaskResultCollectionV1 = z.infer<typeof taskResultCollectionSchema>;
/** ccloop's evidence entry for a setup command that failed before the checks ran (its setupCommands.ts SETUP_EVIDENCE_PREFIX). */
export const SETUP_FAILED_ENTRY = 'setup command failed: ';
/** Only actual controller verifier evidence establishes these facts. Executor text is never consulted. */
const completedVerificationSchema = z.object({ approved: z.boolean(), rejectCategory: z.string(), primaryTargetPaths: z.array(z.string()), failingCommand: z.string().nullable(), safeToRetry: z.boolean(), evidence: z.array(z.string()), pauseSignals: z.array(z.string()), stopSignals: z.array(z.string()) }).passthrough();
export type TaskResultVerification = 'not-run' | 'in-progress' | 'passed' | 'failed' | 'unavailable';
/** One line of display text, never a command to execute or an identity to compare. */
export function requiredCheckDisplay(text: string): string | undefined {
    const line = text.replace(/[\r\n\u0085\u2028\u2029]+/gu, ' ').replace(/[\p{Cc}\p{Bidi_Control}]/gu, '').trim();
    if (line === '') return undefined;
    const bytes = Buffer.from(line, 'utf8');
    let end = Math.min(512, bytes.length);
    while (end < bytes.length && (bytes[end]! & 0xc0) === 0x80) end--;
    return bytes.subarray(0, end).toString('utf8').trimEnd();
}
export function taskResultVerification(manifest: TaskResultManifestV1, bytes: Buffer | null): TaskResultVerification {
    return taskResultVerificationFacts(manifest, bytes).verification;
}
export function taskResultVerificationFacts(manifest: TaskResultManifestV1, bytes: Buffer | null): { verification: TaskResultVerification; failingCommand?: string; setupFailed?: true } {
    if (manifest.stage !== 'verification' || bytes === null)
        return { verification: 'unavailable' };
    try {
        const value: unknown = JSON.parse(bytes.toString('utf8'));
        const marker = typeof value === 'object' && value !== null && 'schema' in value ? value.schema : null;
        if (marker === TASK_RESULT_VERIFICATION_NOT_RUN_SCHEMA) {
            const boundary = taskResultVerificationNotRunSchema.safeParse(value);
            return { verification: boundary.success && boundary.data.attempt === manifest.attempt ? 'not-run' : 'unavailable' };
        }
        const started = taskResultVerificationStartedSchema.safeParse(value);
        if (marker === TASK_RESULT_VERIFICATION_STARTED_SCHEMA)
            return { verification: started.success && started.data.attempt === manifest.attempt ? 'in-progress' : 'unavailable' };
        const completed = completedVerificationSchema.safeParse(value);
        if (!completed.success) return { verification: 'unavailable' };
        const { approved, rejectCategory, failingCommand, evidence } = completed.data;
        if (approved) return { verification: 'passed' };
        const display = rejectCategory === 'required-check-failed' && failingCommand !== null ? requiredCheckDisplay(failingCommand) : undefined;
        return { verification: 'failed', ...(display === undefined ? {} : { failingCommand: display }),
            ...(evidence.some((entry) => entry.startsWith(SETUP_FAILED_ENTRY)) ? { setupFailed: true as const } : {}) };
    }
    catch {
        return { verification: 'unavailable' };
    }
}
/** One check an attempt was retried after (tester #539): a red required check re-run, or the rejection a later attempt followed. */
export type CheckRetry = { rejectCategory: string; command: string | null; count: number };
const checkOutcomesSchema = z.array(z.object({ command: z.string(), exits: z.array(z.string()) }).passthrough());
/**
 * Tester #539: what a completed verification says about checks retried -- `reruns`, ccloop's whole re-runs of a red
 * required check inside the attempt (its `checkOutcomes`, written only under plan v5's intermittentChecks "rerun-v1"; the
 * count is the re-runs after the red first run), and `rejection`, when it did not approve. Null for anything that is not a
 * completed verification. Commands are display text (requiredCheckDisplay).
 */
export function verificationRetryFacts(bytes: Buffer): { rejection: Omit<CheckRetry, 'count'> | null; reruns: CheckRetry[] } | null {
    try {
        const completed = completedVerificationSchema.safeParse(JSON.parse(bytes.toString('utf8')));
        if (!completed.success) return null;
        const outcomes = checkOutcomesSchema.safeParse((completed.data as { checkOutcomes?: unknown }).checkOutcomes ?? []);
        const reruns = (outcomes.success ? outcomes.data : []).filter(o => o.exits.length > 1)
            .map(o => ({ rejectCategory: 'required-check-failed', command: requiredCheckDisplay(o.command) ?? null, count: o.exits.length - 1 }));
        const { approved, rejectCategory, failingCommand } = completed.data;
        const category = requiredCheckDisplay(rejectCategory)?.slice(0, 200) ?? 'unknown';
        return { rejection: approved ? null : { rejectCategory: category, command: failingCommand === null ? null : requiredCheckDisplay(failingCommand) ?? null }, reruns };
    }
    catch {
        return null;
    }
}
/** Source-observed attempt freshness is independent of admitted evidence/capture cursor. */
export const taskResultCurrentAttemptFactSchema = z.object({
    schema: z.literal('orca-task-result-current-attempt-v1'), identity: taskResultIdentitySchema, revision: safe, currentAttempt: safe,
}).strict();
export type TaskResultCurrentAttemptFactV1 = z.infer<typeof taskResultCurrentAttemptFactSchema>;
