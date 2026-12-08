import { createHash } from 'node:crypto';
import type { AdmissionGate } from './admissionGate.js';
import { writeArtifact } from './archive.js';
import { readRun } from './runRecord.js';
import { sha256Canonical } from './canonicalJson.js';
import { ControlError } from './errors.js';
import type { ExecutionPort, StartEnvelope } from './executionPort.js';
import type { ControlStore } from './store.js';
import type { ArtifactRef } from './types.js';
import { MAX_TASK_RESULT_EVIDENCE_BYTES, MAX_TASK_RESULT_FILE_BYTES, TASK_RESULT_FLUSH_TIMEOUT_MS, TASK_RESULT_RPC_TIMEOUT_MS, TaskResultUnsupportedError, safeTaskResultPath, taskResultCollectionSchema, taskResultManifestSchema, taskResultVerificationFacts, type TaskResultCollectionV1 } from './taskResultProtocol.js';
import { readTaskResultState, saveTaskResultState, taskResultManifestRefs, type TaskResultState, type TaskResultObservation } from './taskResultStore.js';
export interface TaskResultCollectorDeps {
    store: ControlStore;
    admissionGate?: AdmissionGate;
    resolve(runId: string): {
        input: StartEnvelope;
        executionId: string;
        port: ExecutionPort;
    } | null;
}
export interface TaskResultCollector {
    schedule(runId: string): void;
    flush(runId: string): Promise<void>;
    stop(): Promise<void>;
}
type RunOwner = NonNullable<ReturnType<TaskResultCollectorDeps['resolve']>>;
const ownerIdentity = ({ input, executionId }: RunOwner) => sha256Canonical({ input, executionId });
const runIdentity = ({ generation, executionId, ownerToken }: Pick<ReturnType<typeof readRun>, 'generation' | 'executionId' | 'ownerToken'>) =>
    JSON.stringify([generation, executionId, ownerToken]);
class TaskResultRpcTimeoutError extends Error {
    constructor() { super('task-result-rpc-timeout'); }
}
type JobOutcome = 'finished' | 'timed-out';
type Flush = { identity: string | null; deadline: number; done: Promise<void> };
type Retry = { identity: string; deadline: number };
type Job = {
    runId: string;
    cancelled: boolean;
    started: boolean;
    identity?: string;
    /** Set on the one optional retry: its absolute deadline fences every RPC attempt. */
    deadline?: number;
    retry?: boolean;
    // Ruling (2026-11-18 tester batch D review 3): a schedule() that arrives while this job is in flight (a later collect,
    // e.g. step C after ccloop's final attempt) may carry a page the job already read past; the job runs once more after.
    dirty: boolean;
    done: Promise<JobOutcome>;
    finish: (outcome: JobOutcome) => void;
    cancel: Promise<void>;
    abort: () => void;
};
// Process-wide queue: separate runtimes cannot multiply the two-job limit.
const queue: {
    key: string;
    start: () => Promise<void>;
}[] = [];
let active = 0;
const busyRuns = new Set<string>();
function pump(): void {
    while (active < 2 && queue.length) {
        const index = queue.findIndex(entry => !busyRuns.has(entry.key));
        if (index < 0)
            return;
        const [next] = queue.splice(index, 1);
        active++;
        busyRuns.add(next.key);
        void next.start().catch(() => { }).finally(() => { active--; busyRuns.delete(next.key); pump(); });
    }
}
const collectors = new WeakMap<ControlStore, {
    collector: TaskResultCollector;
    stopped: () => boolean;
    hasPending: (runId: string) => boolean;
    assertRun: (runId: string) => string | null;
    assertFlushOwner: (runId: string, identity: string | null) => void;
}>();
/** Actual source deletion joins the queued job; business transitions do not wait. */
export async function flushTaskResults(store: ControlStore, runId: string): Promise<() => void> {
    const registration = collectors.get(store);
    store.assertOwner();
    const run = runIdentity(readRun(store, runId));
    const owner = registration?.assertRun(runId);
    if (registration)
        registration.assertFlushOwner(runId, owner ?? null);
    await registration?.collector.flush(runId);
    const assertCurrent = () => {
        store.assertOwner();
        if (collectors.get(store) !== registration || runIdentity(readRun(store, runId)) !== run || registration?.assertRun(runId) !== owner)
            throw new Error('task-result-owner-changed');
        if (registration?.hasPending(runId))
            throw new Error('task-result-job-pending');
    };
    assertCurrent();
    return assertCurrent;
}
export function createTaskResultCollector(deps: TaskResultCollectorDeps): TaskResultCollector {
    const existing = collectors.get(deps.store);
    if (existing && !existing.stopped())
        void existing.collector.stop().catch(() => { });
    const jobs = new Map<string, Job>();
    const flushes = new Map<string, Flush>();
    let stopped = false;
    const resolveOwner = (runId: string): RunOwner | null => {
        if (stopped || deps.admissionGate?.draining)
            throw new Error('task-result-job-stopped');
        deps.store.assertOwner();
        const owner = deps.resolve(runId);
        if (owner) {
            const run = readRun(deps.store, runId);
            if (run.generation !== owner.input.claim.generation || run.executionId !== owner.executionId || run.ownerToken !== owner.input.claim.ownerToken)
                throw new Error('task-result-owner-changed');
        }
        return owner;
    };
    const valid = (job: Job, owner: RunOwner) => {
        if (job.cancelled)
            throw new Error('task-result-job-stopped');
        const current = resolveOwner(job.runId);
        if (!current || ownerIdentity(current) !== (job.identity ?? ownerIdentity(owner)))
            throw new Error('task-result-owner-changed');
    };
    const flushOwner = (runId: string, identity: string | null): RunOwner | null => {
        if (identity === null)
            return null;
        try {
            const owner = resolveOwner(runId);
            return owner && ownerIdentity(owner) === identity ? owner : null;
        }
        catch { return null; }
    };
    const retryOwner = (runId: string, retry: Retry): RunOwner | null => {
        const owner = flushOwner(runId, retry.identity);
        return performance.now() < retry.deadline ? owner : null;
    };
    const admitted = async <T>(job: Job, owner: RunOwner, operation: () => Promise<T>) => {
        const release = deps.admissionGate?.enter();
        try {
            valid(job, owner);
            return await operation();
        }
        finally {
            release?.();
        }
    };
    const rpc = async <T>(job: Job, operation: () => Promise<T>): Promise<T> => {
        if (stopped || job.cancelled)
            throw new Error('task-result-job-stopped');
        let timer: NodeJS.Timeout | undefined;
        try {
            return await Promise.race([Promise.resolve().then(operation), job.cancel.then(() => { throw new Error('task-result-job-stopped'); }), new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new TaskResultRpcTimeoutError()), TASK_RESULT_RPC_TIMEOUT_MS); })]);
        }
        finally {
            if (timer)
                clearTimeout(timer);
        }
    };
    const empty = (): TaskResultState => ({ schema: 'orca-task-result-store-v1', identity: null, revision: 0, sourceRevision: 0, currentAttempt: 0, observations: [], status: 'missing', reason: null });
    const diagnostic = async (job: Job, owner: RunOwner, error: unknown) => {
        const old = readTaskResultState(deps.store, job.runId) ?? empty();
        const status = error instanceof TaskResultUnsupportedError ? 'unsupported' : old.observations.length ? 'stale' : 'unavailable';
        await admitted(job, owner, async () => deps.store.transaction(() => { valid(job, owner); saveTaskResultState(deps.store, job.runId, owner.input.claim.groupId, { ...old, status, reason: (error instanceof Error ? error.message : 'task-result-unavailable').slice(0, 256) }); }));
    };
    const acquire = async (job: Job, retry?: Retry): Promise<JobOutcome> => {
        const owner = retry ? retryOwner(job.runId, retry) : deps.resolve(job.runId);
        if (!owner || owner.input.claim.taskId === null || owner.input.work.kind !== 'loop')
            return 'finished';
        job.identity = ownerIdentity(owner);
        try {
            valid(job, owner);
            if (!owner.port.collectTaskResults || !owner.port.readTaskResultEvidence)
                throw new TaskResultUnsupportedError();
            const call = <T>(operation: () => Promise<T>) => rpc(job, () => {
                valid(job, owner);
                // The review's second boundary: the retry's budget is checked in the RPC microtask, not only at start.
                if (job.retry && performance.now() >= job.deadline!)
                    throw new TaskResultRpcTimeoutError();
                return operation();
            });
            for (;;) {
                const old = readTaskResultState(deps.store, job.runId) ?? empty();
                const page = taskResultCollectionSchema.parse(await call(() => owner.port.collectTaskResults!(owner.input, old.revision)));
                const identity = { ...Object.fromEntries(['groupId', 'workItemId', 'taskId', 'runId', 'generation', 'graphVersion', 'targetVersion'].map(k => [k, (owner.input.claim as unknown as Record<string, unknown>)[k]])), executionId: owner.executionId, envelopeHash: sha256Canonical(owner.input) };
                if (sha256Canonical(page.identity) !== sha256Canonical(identity) || (old.identity && sha256Canonical(old.identity) !== sha256Canonical(page.identity)))
                    throw new Error('task-result-identity-invalid');
                validatePage(page, old);
                // A later controller attempt remains authoritative even if saved bytes fail below.
                await admitted(job, owner, async () => deps.store.transaction(() => {
                    valid(job, owner);
                    const current = readTaskResultState(deps.store, job.runId) ?? empty();
                    validatePage(page, current);
                    saveTaskResultState(deps.store, job.runId, page.identity.groupId, { ...current, currentAttemptFact: { schema: 'orca-task-result-current-attempt-v1', identity: page.identity, revision: page.revision, currentAttempt: page.currentAttempt } });
                }));
                const observations: TaskResultObservation[] = [];
                const read = async (manifestRef: ArtifactRef, ref: ArtifactRef, limit = MAX_TASK_RESULT_EVIDENCE_BYTES) => {
                    const bytes = await call(() => owner.port.readTaskResultEvidence!(owner.input, manifestRef, ref));
                    valid(job, owner);
                    if (bytes.length > limit || createHash('sha256').update(bytes).digest('hex') !== ref.hash || ref.artifactId !== 'task-result-' + ref.hash)
                        throw new Error('task-result-evidence-invalid');
                    // Stage one bounded reference; never retain a page-wide collection of file buffers.
                    const saved = await writeArtifact(deps.store, ref.artifactId, bytes, { assertHeld: () => valid(job, owner), admit: operation => admitted(job, owner, operation) });
                    valid(job, owner);
                    if (saved.artifactId !== ref.artifactId || saved.hash !== ref.hash)
                        throw new Error('task-result-evidence-invalid');
                    return bytes;
                };
                for (const observation of page.manifests) {
                    const manifest = taskResultManifestSchema.parse(JSON.parse((await read(observation.ref, observation.ref)).toString('utf8')));
                    if (manifest.revision !== observation.revision || manifest.attempt > page.currentAttempt || sha256Canonical(manifest.identity) !== sha256Canonical(page.identity))
                        throw new Error('task-result-manifest-invalid');
                    const prior = [...old.observations, ...observations].find(o => o.manifest.attempt === manifest.attempt && o.manifest.stage === 'execution');
                    if (manifest.stage === 'verification' && (!prior || sha256Canonical({ outputs: prior.manifest.outputs, executionRef: prior.manifest.executionRef, explanation: prior.manifest.explanation }) !== sha256Canonical({ outputs: manifest.outputs, executionRef: manifest.executionRef, explanation: manifest.explanation })))
                        throw new Error('task-result-snapshot-invalid');
                    if (manifest.stage === 'execution' && prior)
                        throw new Error('task-result-snapshot-invalid');
                    for (const output of manifest.outputs) {
                        if (output.ref && !safeTaskResultPath(output.path))
                            throw new Error('task-result-output-unsafe');
                    }
                    let verification: ReturnType<typeof taskResultVerificationFacts> = { verification: 'unavailable' };
                    for (const ref of taskResultManifestRefs(manifest)) {
                        const output = manifest.outputs.find(o => o.ref?.artifactId === ref.artifactId && o.ref.hash === ref.hash);
                        const bytes = await read(observation.ref, ref, output ? MAX_TASK_RESULT_FILE_BYTES : MAX_TASK_RESULT_EVIDENCE_BYTES);
                        if (output && bytes.length !== output.byteLength)
                            throw new Error('task-result-output-size-invalid');
                        if (manifest.verificationRef?.artifactId === ref.artifactId && manifest.verificationRef.hash === ref.hash)
                            verification = taskResultVerificationFacts(manifest, bytes);
                    }
                    observations.push({ manifestRef: observation.ref, manifest, ...verification });
                }
                // Staged references are private to this job until complete-page membership is admitted.
                await admitted(job, owner, async () => deps.store.transaction(() => {
                    valid(job, owner);
                    const current = readTaskResultState(deps.store, job.runId) ?? empty();
                    if (current.revision !== old.revision || current.sourceRevision > page.revision)
                        throw new Error('task-result-page-stale');
                    validateCurrentFact(page, current);
                    saveTaskResultState(deps.store, job.runId, page.identity.groupId, { currentAttemptFact: current.currentAttemptFact ?? null, schema: 'orca-task-result-store-v1', identity: page.identity, revision: page.nextRevision, sourceRevision: page.revision, currentAttempt: page.currentAttempt, observations: [...current.observations, ...observations], status: page.revision > 0 ? 'available' : 'missing', reason: null });
                }));
                if (page.nextRevision === page.revision)
                    return 'finished';
            }
        }
        catch (error) {
            await diagnostic(job, owner, error).catch(() => { });
            return error instanceof TaskResultRpcTimeoutError || (error instanceof ControlError && error.code === 'control-peer-timeout')
                ? 'timed-out' : 'finished';
        }
    };
    const enqueue = (runId: string, markDirty: boolean, retry?: Retry) => {
        if (stopped || (retry && !retryOwner(runId, retry)))
            return;
        const existing = jobs.get(runId);
        if (existing) {
            // A queued job has not read yet; only an in-flight one can have read past what this schedule is for.
            // The exception is a retry, which may be abandoned entirely at start (owner change or deadline): the
            // ordinary schedule must still run, so it marks the queued retry dirty.
            if (markDirty && (existing.started || existing.retry))
                existing.dirty = true;
            return;
        }
        let finish!: Job['finish'], abort!: () => void;
        const done = new Promise<JobOutcome>(r => { finish = r; }), cancel = new Promise<void>(r => { abort = r; });
        const job: Job = { runId, cancelled: false, started: false, dirty: false, done, finish, cancel, abort, retry: retry !== undefined, deadline: retry?.deadline };
        jobs.set(runId, job);
        queue.push({ key: deps.store.stateDir + ':' + runId, start: async () => {
                job.started = true;
                let outcome: JobOutcome = 'finished';
                try {
                    if (!job.cancelled)
                        outcome = await acquire(job, retry);
                }
                finally {
                    if (jobs.get(runId) === job)
                        jobs.delete(runId);
                    // The re-run is queued before this job's waiters wake, so a flush waiting on it sees the re-run too.
                    if (job.dirty && !job.cancelled)
                        enqueue(runId, false);
                    job.finish(outcome);
                }
            } });
        pump();
    };
    const drain = async (runId: string, flush: Flush) => {
        let timer: NodeJS.Timeout | undefined;
        const deadline = new Promise<void>(resolve => {
            timer = setTimeout(() => {
                const job = jobs.get(runId);
                if (job) {
                    // The diagnostic commits synchronously under the original authority, before the cancellation fence.
                    const owner = !job.started || job.identity === flush.identity ? flushOwner(runId, flush.identity) : null;
                    if (owner)
                        void diagnostic(job, owner, new Error('task-result-flush-timeout')).catch(() => { });
                    job.cancelled = true;
                    job.abort();
                    jobs.delete(runId);
                    // The optional retry expires with this flush, but an ordinary schedule queued behind it does not.
                    if (job.retry && job.dirty)
                        enqueue(runId, false);
                    job.finish('finished');
                }
                resolve();
            }, Math.max(0, Math.ceil(flush.deadline - performance.now())));
        });
        const settled = async () => {
            let retried = false;
            for (let job = jobs.get(runId); job !== undefined; job = jobs.get(runId)) {
                const outcome = await job.done;
                // A dirty successor always takes precedence. Only the last job can earn the optional retry.
                if (!retried && !jobs.has(runId) && outcome === 'timed-out' && flush.identity !== null && job.identity === flush.identity) {
                    retried = true;
                    enqueue(runId, false, { identity: flush.identity, deadline: flush.deadline });
                }
            }
        };
        try {
            enqueue(runId, false);
            await Promise.race([settled(), deadline]);
        }
        finally {
            clearTimeout(timer);
        }
    };
    const collector: TaskResultCollector = { schedule: runId => enqueue(runId, true), flush(runId) {
            const existing = flushes.get(runId);
            if (existing)
                return existing.done;
            if (stopped)
                return Promise.resolve();
            const deadline = performance.now() + TASK_RESULT_FLUSH_TIMEOUT_MS;
            let identity: string | null = null;
            try {
                const owner = resolveOwner(runId);
                if (owner)
                    identity = ownerIdentity(owner);
            }
            catch { /* Unreadable authority cannot authorize retry or expiry diagnostics. */ }
            const flush: Flush = { identity, deadline, done: Promise.resolve().then(() => drain(runId, flush)).finally(() => { flushes.delete(runId); }) };
            flushes.set(runId, flush);
            return flush.done;
        }, async stop() {
            stopped = true;
            for (const job of jobs.values()) {
                job.cancelled = true;
                job.abort();
                if (!job.started)
                    job.finish('finished');
            }
            await Promise.all([...jobs.values()].map(job => job.done));
            jobs.clear();
        } };
    collectors.set(deps.store, { collector, stopped: () => stopped, hasPending: runId => jobs.has(runId), assertRun(runId) {
            const owner = resolveOwner(runId);
            return owner ? ownerIdentity(owner) : null;
        }, assertFlushOwner(runId, identity) {
            const flush = flushes.get(runId), job = jobs.get(runId);
            // Cleanup may not borrow a drain or an in-flight read belonging to a previous owner.
            if ((flush && flush.identity !== identity) || (job?.identity !== undefined && job.identity !== identity))
                throw new Error('task-result-owner-changed');
        } });
    return collector;
}
function validateCurrentFact(page: TaskResultCollectionV1, old: TaskResultState): void {
    const fact = old.currentAttemptFact;
    if (fact && (sha256Canonical(fact.identity) !== sha256Canonical(page.identity) || page.revision < fact.revision || page.currentAttempt < fact.currentAttempt))
        throw new Error('task-result-current-fact-stale');
}
function validatePage(page: TaskResultCollectionV1, old: TaskResultState): void {
    validateCurrentFact(page, old);
    if (page.revision < old.sourceRevision || page.nextRevision < old.revision || page.currentAttempt < old.currentAttempt || page.manifests.some((m, i) => m.revision !== old.revision + i + 1) || page.nextRevision !== (page.manifests.at(-1)?.revision ?? old.revision) || (page.nextRevision < page.revision && page.manifests.length !== 64))
        throw new Error('task-result-page-stale');
}
