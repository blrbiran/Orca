import { createServer } from 'node:http';
import express from 'express';
import { buildApi } from '../../src/panel/api.js';
import { ReviewsWriter } from '../../src/panel/reviewsStore.js';
import { login, quietPanelAuth, seedUser } from '../panel/fixtures/auth.js';
import { collectInto } from '../../src/control/executionDriver.js';
import { writeArtifact, readArtifact } from '../../src/control/archive.js';
import * as resultStore from '../../src/control/taskResultStore.js';
import { setTimeout as realDelay } from 'node:timers/promises';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { writeFile, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, it, expect, vi } from 'vitest';
import { driverHarness } from './fixtures/driverHarness.js';
import { createTaskResultCollector, flushTaskResults } from '../../src/control/taskResultCollector.js';
import { readTaskResultState, readOwnedTaskResultEvidence } from '../../src/control/taskResultStore.js';
import { createExecutionDriver, readStartEnvelope } from '../../src/control/executionDriver.js';
import { sha256Canonical } from '../../src/control/canonicalJson.js';
import { readGroupSummary } from '../../src/panel/controlViews.js';
import { readProjectionState } from '../../src/control/projectionJournal.js';
import { TaskResultUnsupportedError } from '../../src/control/taskResultProtocol.js';
import { ControlError } from '../../src/control/errors.js';
import type { StartEnvelope } from '../../src/control/executionPort.js';
import type { ArtifactRef } from '../../src/control/types.js';
const latch = () => { let release!: (value?: unknown) => void; const promise = new Promise<any>(r => { release = r; }); return { promise, release }; };
import { readWebGroup } from '../../src/control/webService.js';
import { cleanupCommittedRun } from '../../src/control/cleanup.js';
import { createExecutionProfileRouter, resolveProfile } from '../../src/control/profiles.js';
import { profileSnapshot } from './fixtures/web.js';
import { createCcloopExecutionPort } from '../../src/control/ccloopPort.js';
import { chmod, symlink } from 'node:fs/promises';
import { loadScaledMs } from "../helpers/loadScale.js";
const tick = () => new Promise<void>(r => setImmediate(r));
const ref = (bytes: Buffer): ArtifactRef => { const hash = createHash('sha256').update(bytes).digest('hex'); return { artifactId: 'task-result-' + hash, hash }; };
async function fixture() {
    const t = await driverHarness([{ taskId: 'a' }]);
    const runId = await t.claim(), driver = t.driver();
    await t.until(driver, () => t.body(runId).state === 'accepted');
    await driver.stop();
    const input = readStartEnvelope(t.h.store, t.body(runId));
    const { groupId, workItemId, taskId, generation, graphVersion, targetVersion } = input.claim;
    const identity = { groupId, workItemId, taskId, runId, generation, graphVersion, targetVersion, executionId: t.body(runId).executionId, envelopeHash: sha256Canonical(input) };
    const files = new Map<string, Buffer>();
    const add = (value: unknown) => { const b = Buffer.isBuffer(value) ? value : Buffer.from(JSON.stringify(value)); const r = ref(b); files.set(r.artifactId, b); return r; };
    const output = add(Buffer.from('saved result'));
    const execution = add({ changedFiles: ['a'], diffPatch: '', commandOutputs: [], stdoutStderrLog: '' });
    const manifest = (revision = 1, attempt = 1, stage: 'execution' | 'verification' = 'execution', verificationRef: ArtifactRef | null = null) => ({ schema: 'ccloop-task-result-manifest-v1', identity, attempt, revision, stage, explanation: { status: 'missing', reason: null, ref: null }, executionRef: execution, verificationRef, outputs: [{ id: 'output-1', path: 'a', label: 'A', origin: 'changed', status: 'available', byteLength: 12, ref: output }] });
    const m = add(manifest());
    let page: any = { schema: 'ccloop-task-results-v1', identity, currentAttempt: 1, revision: 1, manifests: [{ revision: 1, ref: m }], nextRevision: 1 };
    const port = { ...t.fake.port, collectTaskResults: async (_input: StartEnvelope, _cursor: number) => page, readTaskResultEvidence: async (_input: StartEnvelope, _manifest: ArtifactRef, r: ArtifactRef) => {
            const b = files.get(r.artifactId);
            if (!b)
                throw new Error('missing');
            return b;
        } };
    const resolve = () => ({ input, executionId: identity.executionId, port });
    const collector = createTaskResultCollector({ store: t.h.store, resolve, admissionGate: t.deps.admissionGate });
    return { t, runId, input, identity, files, add, manifest, output, execution, m, port, collector, setPage: (p: any) => { page = p; }, page: () => page, dispose: async () => { await collector.stop(); await t.h.dispose(); } };
}
describe('independent result retention', { timeout: loadScaledMs(30000) }, () => {
    it('retains manifest-owned hashes with stable run/attempt membership and results-only projection changes', async () => {
        const f = await fixture();
        try {
            const before = readProjectionState(f.t.h.store).changeSeq;
            f.collector.schedule(f.runId);
            await f.collector.flush(f.runId);
            expect(readTaskResultState(f.t.h.store, f.runId)).toMatchObject({ status: 'available', revision: 1, currentAttempt: 1, observations: [{ manifestRef: f.m, manifest: { attempt: 1 } }] });
            expect((await readOwnedTaskResultEvidence(f.t.h.store, f.runId, 1, f.m, f.output)).toString()).toBe('saved result');
            expect((await stat(join(f.t.h.store.stateDir, 'artifacts', f.output.artifactId, 'data'))).mode & 0o777).toBe(0o600);
            expect(readProjectionState(f.t.h.store).changeSeq).toBeGreaterThan(before);
            const admitted = readProjectionState(f.t.h.store).changeSeq;
            f.setPage({ ...f.page(), manifests: [] });
            f.collector.schedule(f.runId);
            await f.collector.flush(f.runId);
            expect(readProjectionState(f.t.h.store).changeSeq).toBe(admitted);
            await expect(readOwnedTaskResultEvidence(f.t.h.store, f.runId, 2, f.m, f.output)).rejects.toThrow();
            const forged = f.add(Buffer.from('unowned'));
            await writeArtifact(f.t.h.store, forged.artifactId, f.files.get(forged.artifactId)!);
            await expect(readOwnedTaskResultEvidence(f.t.h.store, f.runId, 1, f.m, forged)).rejects.toThrow();
            await writeFile(join(f.t.h.store.stateDir, 'artifacts', f.output.artifactId, 'data'), 'damage');
            await expect(readOwnedTaskResultEvidence(f.t.h.store, f.runId, 1, f.m, f.output)).rejects.toThrow('artifact-hash-mismatch');
        }
        finally {
            await f.dispose();
        }
    });
    it('shows the terminal check only when the exact final attempt evidence is admitted (#605)', async () => {
        const f = await fixture(), held = latch(), entered = latch();
        try {
            const { store } = f.t.h, group = f.identity.groupId;
            const summary = () => readGroupSummary(store, group).card?.firstFailure;
            const run = f.t.body(f.runId);
            store.db.prepare('UPDATE runs SET body=? WHERE id=?').run(JSON.stringify({ ...run, state: 'blocked', drive: { ...run.drive,
                blockedAt: 'C', blockedReason: 'terminal:failed', outcome: 'failed', finalAttempt: 2,
                failureCause: { cause: 'required-check-failed', phase: 'verify', retries: 0, detail: null },
                lastFailure: { rejectCategory: 'required-check-failed', failingCommand: 'npm run lint' },
            } }), f.runId);
            const verification = (failingCommand: string) => f.add({ approved: false, rejectCategory: 'required-check-failed',
                primaryTargetPaths: ['a'], failingCommand, safeToRetry: false, evidence: [], pauseSignals: [], stopSignals: [] });
            const early = f.add(f.manifest(2, 1, 'verification', verification('npm run lint')));
            const second = f.add(f.manifest(3, 2));
            const final = verification('npm test');
            const rejected = f.add(f.manifest(4, 2, 'verification', final));
            f.setPage({ ...f.page(), revision: 2, nextRevision: 2, manifests: [{ revision: 1, ref: f.m }, { revision: 2, ref: early }] });
            await f.collector.flush(f.runId);
            expect(summary()).toMatchObject({ cause: 'required-check-failed', next: `orca task retry ${group} a` });
            expect(summary()).not.toHaveProperty('failingCommand');
            f.setPage({ ...f.page(), currentAttempt: 2, revision: 4, nextRevision: 4, manifests: [{ revision: 3, ref: second }, { revision: 4, ref: rejected }] });
            const read = f.port.readTaskResultEvidence;
            f.port.readTaskResultEvidence = async (...args) => {
                if (args[2].artifactId === final.artifactId) { entered.release(); await held.promise; }
                return read(...args);
            };
            const flush = f.collector.flush(f.runId);
            await entered.promise;
            const beforeAdmission = readProjectionState(store).changeSeq;
            expect(summary()).not.toHaveProperty('failingCommand');
            held.release();
            await flush;
            expect(readProjectionState(store).changeSeq).toBeGreaterThan(beforeAdmission);
            expect(summary()).toMatchObject({ failingCommand: 'npm test' });
            // An admitted receipt is scoped to the run and the selected manifest, even across old stored rows.
            const state = readTaskResultState(store, f.runId)!;
            const writeState = (value: unknown) => store.db.prepare('UPDATE outbox SET body=? WHERE id=?').run(JSON.stringify(value), `task-results:${f.runId}`);
            writeState({ ...state, identity: { ...state.identity, taskId: 'other-task' } });
            expect(summary()).not.toHaveProperty('failingCommand');
            const latest = state.observations.at(-1)!;
            writeState({ ...state, observations: [...state.observations.slice(0, -1), { ...latest,
                manifest: { ...latest.manifest, identity: { ...latest.manifest.identity, taskId: 'other-task' } },
            }] });
            expect(summary()).not.toHaveProperty('failingCommand');
            writeState(state);
            const weird = verification('npm test\r\n\u0085\u2028\u2029\u202E\u0007' + '字'.repeat(200));
            const bounded = f.add(f.manifest(5, 2, 'verification', weird));
            f.setPage({ ...f.page(), revision: 5, nextRevision: 5, manifests: [{ revision: 5, ref: bounded }] });
            await f.collector.flush(f.runId);
            expect(summary()).toMatchObject({ failingCommand: 'npm test ' + '字'.repeat(167) });
            const unavailable = f.add(f.manifest(6, 2, 'verification', f.add({ approved: false })));
            f.setPage({ ...f.page(), revision: 6, nextRevision: 6, manifests: [{ revision: 6, ref: unavailable }] });
            await f.collector.flush(f.runId);
            expect(summary()).not.toHaveProperty('failingCommand');
        } finally { held.release(); await f.dispose(); }
    });
    it('never admits a partial/corrupt page or rolls history backward and retries transient faults', async () => {
        const f = await fixture();
        try {
            const originalReader = f.port.readTaskResultEvidence;
            f.port.readTaskResultEvidence = async (...args) => args[2].artifactId === f.output.artifactId ? Buffer.from('fake result!') : originalReader(...args);
            await f.collector.flush(f.runId);
            expect(readTaskResultState(f.t.h.store, f.runId)).toMatchObject({ status: 'unavailable', revision: 0, observations: [] });
            f.port.readTaskResultEvidence = originalReader;
            await f.collector.flush(f.runId);
            const start = readTaskResultState(f.t.h.store, f.runId)!;
            const m2 = f.add(f.manifest(2, 2));
            f.setPage({ ...f.page(), currentAttempt: 2, revision: 2, nextRevision: 2, manifests: [{ revision: 2, ref: m2 }] });
            const original = f.port.readTaskResultEvidence;
            f.port.readTaskResultEvidence = async (...args) => args[2].artifactId === f.output.artifactId ? Buffer.from('forged') : original(...args);
            await f.collector.flush(f.runId);
            expect(readTaskResultState(f.t.h.store, f.runId)).toMatchObject({ status: 'stale', revision: 1, observations: start.observations });
            f.port.readTaskResultEvidence = original;
            await f.collector.flush(f.runId);
            expect(readTaskResultState(f.t.h.store, f.runId)).toMatchObject({ status: 'available', revision: 2, currentAttempt: 2, observations: [{ manifest: { attempt: 1 } }, { manifest: { attempt: 2 } }] });
            f.setPage({ ...f.page(), currentAttempt: 1, revision: 1, nextRevision: 1, manifests: [] });
            await f.collector.flush(f.runId);
            expect(readTaskResultState(f.t.h.store, f.runId)).toMatchObject({ revision: 2, currentAttempt: 2, observations: [{ manifest: { attempt: 1 } }, { manifest: { attempt: 2 } }] });
        }
        finally {
            await f.dispose();
        }
    });
    it('requires contiguous complete pages, identity and immutable execution snapshot successors', async () => {
        const f = await fixture();
        try {
            f.setPage({ ...f.page(), nextRevision: 0 });
            await f.collector.flush(f.runId);
            expect(readTaskResultState(f.t.h.store, f.runId)).toMatchObject({ status: 'unavailable', revision: 0, observations: [] });
            f.setPage({ ...f.page(), nextRevision: 1, identity: { ...f.identity, generation: 2 } });
            await f.collector.flush(f.runId);
            expect(readTaskResultState(f.t.h.store, f.runId)?.revision).toBe(0);
            f.setPage({ ...f.page(), identity: f.identity });
            await f.collector.flush(f.runId);
            const changed = f.add(Buffer.from('new snapshot'));
            const m2 = f.add({ ...f.manifest(2, 1, 'verification', f.add({ schema: 'ccloop-task-result-verification-started-v1', attempt: 1, status: 'in-progress' })), outputs: [{ ...f.manifest().outputs[0], ref: changed }] });
            f.setPage({ ...f.page(), revision: 2, nextRevision: 2, manifests: [{ revision: 2, ref: m2 }] });
            await f.collector.flush(f.runId);
            expect(readTaskResultState(f.t.h.store, f.runId)).toMatchObject({ status: 'stale', revision: 1 });
        }
        finally {
            await f.dispose();
        }
    });
    it('separates actual verifier start, completion and unavailable evidence from executor claims', async () => {
        const f = await fixture();
        try {
            const started = f.add({ schema: 'ccloop-task-result-verification-started-v1', attempt: 1, status: 'in-progress' });
            const complete = f.add({ approved: false, rejectCategory: 'check', primaryTargetPaths: ['a'], failingCommand: 'test', safeToRetry: true, evidence: [], pauseSignals: [], stopSignals: [] });
            const m2 = f.add(f.manifest(2, 1, 'verification', started)), m3 = f.add(f.manifest(3, 1, 'verification', complete));
            f.setPage({ ...f.page(), revision: 3, nextRevision: 3, manifests: [{ revision: 1, ref: f.m }, { revision: 2, ref: m2 }, { revision: 3, ref: m3 }] });
            await f.collector.flush(f.runId);
            expect(readTaskResultState(f.t.h.store, f.runId)?.observations.map(o => o.verification)).toEqual(['unavailable', 'in-progress', 'failed']);
        }
        finally {
            await f.dispose();
        }
    });
    it.each(['owner', 'drain', 'shutdown', 'run-owner', 'lease'])('rejects late writes after %s fence', async (fence) => {
        const f = await fixture(), held = latch(), entered = latch();
        try {
            f.port.readTaskResultEvidence = async () => { entered.release(); await held.promise; return f.files.get(f.m.artifactId)!; };
            f.collector.schedule(f.runId);
            await entered.promise;
            const before = readProjectionState(f.t.h.store).changeSeq;
            const admittedBeforeFence = readTaskResultState(f.t.h.store, f.runId);
            let stopping: Promise<void> | undefined;
            if (fence === 'owner') {
                const path = join(f.t.h.store.stateDir, 'service-lock', 'owner.json');
                const owner = JSON.parse(await readFile(path, 'utf8'));
                await writeFile(path, JSON.stringify({ ...owner, nonce: 'new-owner' }));
            }
            if (fence === 'drain')
                await f.t.deps.admissionGate!.beginDrain().beforeWriterTransaction;
            if (fence === 'shutdown')
                stopping = f.collector.stop();
            if (fence === 'run-owner') {
                const body = f.t.body(f.runId);
                body.executionId = 'replaced';
                f.t.h.store.db.prepare('UPDATE runs SET body=? WHERE id=?').run(JSON.stringify(body), f.runId);
            }
            if (fence === 'lease') {
                const body = f.t.body(f.runId);
                body.ownerToken = 'replaced';
                f.t.h.store.db.prepare('UPDATE runs SET body=? WHERE id=?').run(JSON.stringify(body), f.runId);
            }
            held.release();
            await (stopping ?? f.collector.flush(f.runId));
            expect(readTaskResultState(f.t.h.store, f.runId)).toEqual(admittedBeforeFence);
            expect(readProjectionState(f.t.h.store).changeSeq).toBe(before);
        }
        finally {
            held.release();
            await f.dispose();
        }
    });
    it('core usage and terminal settle independently during a blocked optional RPC', async () => {
        const f = await fixture(), held = latch(), entered = latch();
        let driver: ReturnType<typeof createExecutionDriver> | undefined;
        let collecting: Promise<boolean> | undefined;
        try {
            vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
            f.port.collectTaskResults = async () => { entered.release(); await held.promise; return f.page(); };
            f.collector.schedule(f.runId);
            f.collector.schedule(f.runId);
            await entered.promise;
            driver = createExecutionDriver({ ...f.t.deps, taskResults: f.collector });
            collecting = driver.round();
            expect(await Promise.race([collecting.then(() => 'core-progress'), realDelay(loadScaledMs(1500)).then(() => 'metadata-gated')])).toBe('core-progress');
            expect(f.t.body(f.runId)).toMatchObject({ state: 'collected', highWater: 2, cumulative: { work: { tokens: 10 } } });
            held.release();
            await collecting;
            await f.collector.flush(f.runId);
            vi.useRealTimers();
            await f.t.until(driver, () => f.t.body(f.runId).state === 'settled');
            expect(f.t.body(f.runId)).toMatchObject({ state: 'settled', highWater: 2, cumulative: { work: { tokens: 10 } } });
            held.release();
            await f.collector.flush(f.runId);
            await driver.stop();
        }
        finally {
            held.release();
            await collecting?.catch(() => { });
            vi.useRealTimers();
            await driver?.stop();
            await f.dispose();
        }
    });
    it('optional RPC timeout is bounded and a real peer refusal alone means unsupported', async () => {
        const f = await fixture();
        try {
            f.port.collectTaskResults = async () => new Promise(() => { });
            await f.collector.flush(f.runId);
            expect(readTaskResultState(f.t.h.store, f.runId)).toMatchObject({ status: 'unavailable', revision: 0 });
            f.port.collectTaskResults = async () => { throw new TaskResultUnsupportedError(); };
            await f.collector.flush(f.runId);
            expect(readTaskResultState(f.t.h.store, f.runId)?.status).toBe('unsupported');
        }
        finally {
            await f.dispose();
        }
    });
});
describe('retention queue and source deletion', { timeout: loadScaledMs(30000) }, () => {
    it('permits at most two process-wide jobs and deduplicates one run across schedule/flush', async () => {
        const fixtures = await Promise.all([fixture(), fixture(), fixture()]);
        const held = latch();
        let entered = 0;
        try {
            for (const f of fixtures)
                f.port.collectTaskResults = async () => { entered++; await held.promise; return f.page(); };
            for (const f of fixtures) {
                f.collector.schedule(f.runId);
                f.collector.schedule(f.runId);
            }
            await tick();
            expect(entered).toBe(2);
            expect(readTaskResultState(fixtures[2].t.h.store, fixtures[2].runId)).toBeNull();
            const flushing = fixtures.map(f => f.collector.flush(f.runId));
            await tick();
            expect(entered).toBe(2);
            held.release();
            await Promise.all(flushing);
            // Ruling (2026-11-18 tester batch D review 3): a schedule that arrives while a run's job is in flight marks it
            // dirty, so the job runs once more after (ccloop's page may have moved past what the job read). The first two
            // runs' second schedule came while their job was in flight: one re-run each, and a flush waits for it. The
            // queued run's second schedule is still folded into its one job: 2 + 2 re-runs + 1 = 5.
            expect(entered).toBe(5);
            for (const f of fixtures)
                expect(readTaskResultState(f.t.h.store, f.runId)?.revision).toBe(1);
        }
        finally {
            held.release();
            await Promise.all(fixtures.map(f => f.dispose()));
        }
    });
    // Tester #321 C1, review 3 (I-B): ccloop's later page (the final attempt) arrives while the run's job is in flight on an
    // earlier one; the schedule step C makes then must not be dropped, or the stored page lags at the earlier attempt.
    it('a schedule while the job is in flight re-runs it once after, and a flush waits for that re-run', async () => {
        const f = await fixture();
        const held = latch(), entered = latch();
        let calls = 0;
        try {
            const original = f.port.collectTaskResults, attemptOne = f.page();
            // The first job asked ccloop before the final attempt existed: it answers attempt 1's page.
            f.port.collectTaskResults = async (...args) => { calls++; if (calls === 1) { entered.release(); await held.promise; return attemptOne; } return original(...args); };
            f.collector.schedule(f.runId);
            await entered.promise;
            // ccloop's final attempt lands while the first job is still reading attempt 1's page.
            const m2 = f.add(f.manifest(2, 2));
            f.setPage({ ...f.page(), currentAttempt: 2, revision: 2, nextRevision: 2, manifests: [{ revision: 2, ref: m2 }] });
            f.collector.schedule(f.runId);
            f.collector.schedule(f.runId);
            const flushing = f.collector.flush(f.runId);
            held.release();
            await flushing;
            // mutation: drop the dirty mark in schedule() -> one call and the page stays at attempt 1, red here.
            // mutation: re-run a dirty job but let flush wait only on the first job -> attempt 1 read here, red here.
            expect(readTaskResultState(f.t.h.store, f.runId)).toMatchObject({ status: 'available', revision: 2, currentAttempt: 2 });
            // Two schedules during the one in-flight job: one re-run, not two.
            expect(calls).toBe(2);
        }
        finally {
            held.release();
            await f.dispose();
        }
    });
    it.each(['outer', 'peer'])('shares one %s timeout retry and retains final bytes before source removal', async (deadline) => {
        const f = await fixture(), entered = latch(), releaseTimeout = latch();
        const driver = createExecutionDriver({ ...f.t.deps, taskResults: f.collector });
        let cleanup: ReturnType<typeof cleanupCommittedRun> | undefined;
        try {
            await f.t.until(driver, () => f.t.body(f.runId).state === 'settled');
            await f.collector.flush(f.runId);
            const verification = f.add({ approved: true, rejectCategory: '', primaryTargetPaths: [], failingCommand: null,
                safeToRetry: false, evidence: ['verified'], pauseSignals: [], stopSignals: [] });
            const final = f.add(f.manifest(2, 1, 'verification', verification));
            f.setPage({ ...f.page(), revision: 2, nextRevision: 2, manifests: [{ revision: 2, ref: final }] });
            const cursors: number[] = [];
            f.port.collectTaskResults = async (_input, cursor) => {
                cursors.push(cursor);
                if (cursors.length === 1) {
                    entered.release();
                    await releaseTimeout.promise;
                    throw new ControlError('control-peer-timeout');
                }
                return f.page();
            };
            const { store } = f.t.h;
            const settled = f.t.body(f.runId);
            let admissions = 0;
            vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
            cleanup = cleanupCommittedRun(store, f.runId, f.input.work.sourceDir, { async admit(operation) {
                if (++admissions === 2) {
                    expect(cursors).toEqual([1, 1]);
                    expect(readTaskResultState(store, f.runId)).toMatchObject({ status: 'available', revision: 2 });
                    expect(readTaskResultState(store, f.runId)?.observations.at(-1)).toMatchObject({ manifestRef: final, verification: 'passed' });
                    expect(await readOwnedTaskResultEvidence(store, f.runId, 1, final, verification)).toEqual(f.files.get(verification.artifactId));
                    expect((await stat(f.input.work.sourceDir)).isDirectory()).toBe(true);
                }
                return operation();
            } });
            const removal = cleanup.catch(error => error);
            await entered.promise;
            const joined = f.collector.flush(f.runId);
            if (deadline === 'outer')
                await vi.advanceTimersByTimeAsync(1000);
            else
                releaseTimeout.release();
            await joined;
            expect(await removal).toEqual({ removed: true });
            await expect(stat(f.input.work.sourceDir)).rejects.toMatchObject({ code: 'ENOENT' });
            expect(f.t.body(f.runId)).toEqual(settled);
        }
        finally {
            releaseTimeout.release();
            vi.useRealTimers();
            await cleanup?.catch(() => { });
            await driver.stop();
            await f.dispose();
        }
    });
    it.each([false, true])('retries a persistent timeout once even if the retry goes dirty (%s)', async (dirty) => {
        const f = await fixture();
        let calls = 0;
        try {
            f.port.collectTaskResults = async () => {
                if (++calls === 2 && dirty)
                    f.collector.schedule(f.runId);
                if (calls > 3)
                    throw new Error('unexpected-extra-read');
                throw new ControlError('control-peer-timeout');
            };
            const first = f.collector.flush(f.runId);
            const joined = f.collector.flush(f.runId);
            await Promise.all([first, joined]);
            expect(calls).toBe(dirty ? 3 : 2);
            expect(readTaskResultState(f.t.h.store, f.runId)).toMatchObject({ status: 'unavailable', reason: 'control-peer-timeout' });
        }
        finally { await f.dispose(); }
    });
    it.each([false, true])('decides whether to retry from the last dirty job outcome (timed out: %s)', async (dirtyTimeout) => {
        const f = await fixture();
        let calls = 0;
        try {
            f.port.collectTaskResults = async () => {
                calls++;
                if (calls === 1) {
                    f.collector.schedule(f.runId);
                    throw new ControlError('control-peer-timeout');
                }
                if (calls === 2 && dirtyTimeout)
                    throw new ControlError('control-peer-timeout');
                return f.page();
            };
            await f.collector.flush(f.runId);
            expect(readTaskResultState(f.t.h.store, f.runId)).toMatchObject({ status: 'available', revision: 1 });
            expect(calls).toBe(dirtyTimeout ? 3 : 2);
        }
        finally { await f.dispose(); }
    });
    it.each(['foreign identity', 'corrupt evidence', 'untyped peer timeout', 'untyped outer timeout'])('does not retry %s', async (fault) => {
        const f = await fixture();
        let calls = 0;
        try {
            f.port.collectTaskResults = async () => {
                calls++;
                if (fault.startsWith('untyped'))
                    throw new Error(fault === 'untyped peer timeout' ? 'control-peer-timeout' : 'task-result-rpc-timeout');
                if (fault === 'foreign identity')
                    return { ...f.page(), identity: { ...f.identity, generation: f.identity.generation + 1 } };
                return f.page();
            };
            if (fault === 'corrupt evidence')
                f.port.readTaskResultEvidence = async () => Buffer.from('wrong bytes');
            await f.collector.flush(f.runId);
            expect(readTaskResultState(f.t.h.store, f.runId)).toMatchObject({ status: 'unavailable', revision: 0 });
            expect(calls).toBe(1);
        }
        finally { await f.dispose(); }
    });
    it('flushes owned queued results before actual source deletion after settled budget, preserving saved bytes', async () => {
        const f = await fixture(), held = latch(), entered = latch(), deleting = latch();
        const driver = createExecutionDriver({ ...f.t.deps, taskResults: f.collector });
        let deletingSource: Promise<{
            removed: boolean;
        }> | undefined;
        try {
            await f.t.until(driver, () => f.t.body(f.runId).state === 'landed');
            const before = readWebGroup(f.t.h.store, 'g').ledger.committedRemaining.tokens;
            const remaining = f.t.body(f.runId).remaining;
            await f.t.until(driver, () => f.t.body(f.runId).state === 'settled');
            await f.collector.flush(f.runId);
            f.t.h.store.db.prepare("DELETE FROM outbox WHERE id=?").run('task-results:' + f.runId);
            const original = f.port.collectTaskResults;
            f.port.collectTaskResults = async (...args) => { entered.release(); await held.promise; return original(...args); };
            f.collector.schedule(f.runId);
            await entered.promise;
            deletingSource = cleanupCommittedRun(f.t.h.store, f.runId, f.input.work.sourceDir, { beforeCleanup: async () => { deleting.release(); } });
            await deleting.promise;
            await tick();
            expect((await stat(f.input.work.sourceDir)).isDirectory()).toBe(true);
            expect(readTaskResultState(f.t.h.store, f.runId)).toBeNull();
            expect(f.t.body(f.runId).state).toBe('settled');
            expect(f.t.h.store.db.prepare('SELECT active FROM runs WHERE id=?').get(f.runId)).toEqual({ active: 0 });
            expect(readWebGroup(f.t.h.store, 'g').ledger.committedRemaining.tokens).toBe(before - remaining.work.tokens - remaining.handoff.tokens);
            held.release();
            expect(await deletingSource).toEqual({ removed: true });
            await expect(stat(f.input.work.sourceDir)).rejects.toThrow();
            expect((await readOwnedTaskResultEvidence(f.t.h.store, f.runId, 1, f.m, f.output)).toString()).toBe('saved result');
        }
        finally {
            held.release();
            await deletingSource?.catch(() => { });
            await driver.stop();
            await f.dispose();
        }
    });
    it.each(['available', 'unavailable'])('includes global queue wait in the 67000-ms flush deadline with %s authority and fences late evidence', async (authority) => {
        const fixtures = await Promise.all([fixture(), fixture(), fixture()]);
        const [first, second, queued] = fixtures;
        let queuedCalls = 0;
        try {
            for (const f of [first, second]) {
                const observations = Array.from({ length: 64 }, (_, i) => ({ revision: i + 1, ref: f.add(f.manifest(i + 1, i + 1)) }));
                f.setPage({ ...f.page(), revision: 64, nextRevision: 64, currentAttempt: 64, manifests: observations });
                f.port.readTaskResultEvidence = async (_i, _m, r) => { await new Promise(resolve => setTimeout(resolve, 999)); return f.files.get(r.artifactId)!; };
            }
            queued.port.collectTaskResults = async () => { queuedCalls++; return queued.page(); };
            vi.useFakeTimers();
            first.collector.schedule(first.runId);
            second.collector.schedule(second.runId);
            let collector = queued.collector;
            if (authority === 'unavailable')
                collector = createTaskResultCollector({ store: queued.t.h.store, resolve() { throw new Error('authority-unreadable'); } });
            const flushing = collector.flush(queued.runId);
            await vi.advanceTimersByTimeAsync(67000);
            await flushing;
            expect(queuedCalls).toBe(0);
            if (authority === 'available')
                expect(readTaskResultState(queued.t.h.store, queued.runId)).toMatchObject({ status: 'unavailable', reason: 'task-result-flush-timeout', revision: 0 });
            else
                expect(readTaskResultState(queued.t.h.store, queued.runId)).toBeNull();
            await first.collector.stop();
            await second.collector.stop();
            await vi.advanceTimersByTimeAsync(1000);
            expect(queuedCalls).toBe(0);
            if (authority === 'available')
                expect(readTaskResultState(queued.t.h.store, queued.runId)?.revision).toBe(0);
            else
                expect(readTaskResultState(queued.t.h.store, queued.runId)).toBeNull();
            await collector.stop();
        }
        finally {
            vi.useRealTimers();
            await Promise.all(fixtures.map(f => f.dispose()));
        }
    });
    it.each(['deadline', 'deadline-at-start', 'handover-at-deadline', 'handover-at-start', 'handover-at-enqueue', 'handover-before-cleanup', 'drain', 'stop'])('fences a queued retry at %s', async (fence) => {
        const f = await fixture();
        const blockers = await Promise.all([fixture(), fixture()]);
        let owner = { input: f.input, executionId: f.identity.executionId, port: f.port };
        const collector = createTaskResultCollector({ store: f.t.h.store, admissionGate: f.t.deps.admissionGate, resolve: () => owner });
        let calls = 0, blockerStarts = 0, drained = false;
        const replaceOwner = () => {
            const run = f.t.body(f.runId);
            const generation = run.generation + 1, executionId = 'replacement-execution', ownerToken = 'replacement-lease';
            f.t.h.store.db.prepare('UPDATE runs SET body=? WHERE id=?').run(JSON.stringify({ ...run, generation, executionId, ownerToken }), f.runId);
            owner = { ...owner, executionId, input: { ...f.input, claim: { ...f.input.claim, generation, ownerToken } } };
        };
        try {
            for (const blocker of blockers) {
                const manifests = Array.from({ length: 64 }, (_, i) => ({ revision: i + 1, ref: blocker.add(blocker.manifest(i + 1, i + 1)) }));
                blocker.setPage({ ...blocker.page(), revision: 64, nextRevision: 64, currentAttempt: 64, manifests });
                blocker.port.collectTaskResults = async () => { blockerStarts++; return blocker.page(); };
                blocker.port.readTaskResultEvidence = async (_i, _m, r) => {
                    await new Promise(resolve => setTimeout(resolve, 999));
                    return blocker.files.get(r.artifactId)!;
                };
            }
            f.port.collectTaskResults = async () => {
                if (++calls === 1) {
                    for (const blocker of blockers)
                        blocker.collector.schedule(blocker.runId);
                    await new Promise(resolve => setTimeout(resolve, 999));
                    if (fence === 'handover-at-enqueue')
                        replaceOwner();
                    throw new ControlError('control-peer-timeout');
                }
                return f.page();
            };
            vi.useFakeTimers();
            const flushing = collector.flush(f.runId).then(() => { drained = true; });
            await vi.advanceTimersByTimeAsync(1000);
            expect(blockerStarts).toBe(2);
            expect(calls).toBe(1);
            const beforeFence = readTaskResultState(f.t.h.store, f.runId);
            if (fence === 'handover-at-enqueue') {
                expect(drained).toBe(true);
                expect(beforeFence).toBeNull();
                return;
            }
            expect(drained).toBe(false);
            expect(beforeFence).toMatchObject({ status: 'unavailable', reason: 'control-peer-timeout' });
            const joined = collector.flush(f.runId);
            if (fence.startsWith('handover'))
                replaceOwner();
            const cleanupGuard = fence === 'handover-before-cleanup'
                ? flushTaskResults(f.t.h.store, f.runId).catch((error: unknown) => error)
                : undefined;
            if (fence.endsWith('deadline')) {
                await vi.advanceTimersByTimeAsync(65999);
                expect(drained).toBe(false);
                await vi.advanceTimersByTimeAsync(1);
                expect(drained).toBe(true);
                await joined;
            }
            if (fence === 'drain')
                await f.t.deps.admissionGate!.beginDrain().beforeWriterTransaction;
            if (fence === 'stop')
                await collector.stop();
            if (fence === 'deadline-at-start') {
                // Queue slots become available after the absolute deadline, before the timer callback runs.
                const pastDeadline = performance.now() + 67000;
                vi.spyOn(performance, 'now').mockReturnValue(pastDeadline);
            }
            await Promise.all(blockers.map(blocker => blocker.collector.stop()));
            await Promise.all([flushing, joined]);
            if (cleanupGuard)
                expect(await cleanupGuard).toMatchObject({ message: 'task-result-owner-changed' });
            expect(calls).toBe(1);
            expect(readTaskResultState(f.t.h.store, f.runId)).toEqual(fence === 'deadline'
                ? { ...beforeFence, reason: 'task-result-flush-timeout' } : beforeFence);
        }
        finally {
            vi.restoreAllMocks();
            vi.useRealTimers();
            await collector.stop();
            await Promise.all([f, ...blockers].map(fixture => fixture.dispose()));
        }
    });
    it.each(['owner', 'deadline', 'timer'])('keeps an ordinary schedule when the queued retry is abandoned by %s', async (fence) => {
        const f = await fixture();
        const blockers = await Promise.all([fixture(), fixture()]);
        let owner = { input: f.input, executionId: f.identity.executionId, port: f.port };
        const collector = createTaskResultCollector({ store: f.t.h.store, admissionGate: f.t.deps.admissionGate, resolve: () => owner });
        let calls = 0, blockerStarts = 0;
        try {
            for (const blocker of blockers) {
                const manifests = Array.from({ length: 64 }, (_, i) => ({ revision: i + 1, ref: blocker.add(blocker.manifest(i + 1, i + 1)) }));
                blocker.setPage({ ...blocker.page(), revision: 64, nextRevision: 64, currentAttempt: 64, manifests });
                blocker.port.collectTaskResults = async () => { blockerStarts++; return blocker.page(); };
                blocker.port.readTaskResultEvidence = async (_i, _m, r) => {
                    await new Promise(resolve => setTimeout(resolve, 999));
                    return blocker.files.get(r.artifactId)!;
                };
            }
            f.port.collectTaskResults = async () => {
                if (++calls === 1) {
                    for (const blocker of blockers)
                        blocker.collector.schedule(blocker.runId);
                    await new Promise(resolve => setTimeout(resolve, 999));
                    throw new ControlError('control-peer-timeout');
                }
                return f.page();
            };
            vi.useFakeTimers();
            const flushing = collector.flush(f.runId);
            await vi.advanceTimersByTimeAsync(1000);
            expect(blockerStarts).toBe(2);
            expect(calls).toBe(1);
            collector.schedule(f.runId);
            if (fence === 'owner') {
                const input = { ...f.input, claim: { ...f.input.claim, generation: 2, ownerToken: 'new-lease' } };
                const identity = { ...f.identity, generation: 2, envelopeHash: sha256Canonical(input), executionId: 'new-execution' };
                const run = f.t.body(f.runId);
                f.t.h.store.db.prepare('UPDATE runs SET body=? WHERE id=?').run(JSON.stringify({ ...run, generation: 2, ownerToken: 'new-lease', executionId: 'new-execution' }), f.runId);
                const m = f.add({ ...f.manifest(), identity });
                f.setPage({ ...f.page(), identity, manifests: [{ revision: 1, ref: m }] });
                owner = { input, executionId: 'new-execution', port: f.port };
            }
            else if (fence === 'deadline') {
                const pastDeadline = performance.now() + 67000;
                vi.spyOn(performance, 'now').mockReturnValue(pastDeadline);
            } else {
                const cleanupGuard = flushTaskResults(f.t.h.store, f.runId).catch((error: unknown) => error);
                await vi.advanceTimersByTimeAsync(66000);
                await flushing;
                expect(await cleanupGuard).toMatchObject({ message: 'task-result-job-pending' });
                expect(calls).toBe(1);
            }
            await Promise.all(blockers.map(blocker => blocker.collector.stop()));
            await flushing;
            if (fence === 'timer') {
                await vi.advanceTimersByTimeAsync(0);
                expect(calls).toBe(2); // Prove the scheduled read starts without another flush to create it.
                await collector.flush(f.runId);
            }
            expect(calls).toBe(2);
            expect(readTaskResultState(f.t.h.store, f.runId)).toMatchObject({ status: 'available', revision: 1 });
        }
        finally {
            vi.restoreAllMocks();
            vi.useRealTimers();
            await collector.stop();
            await Promise.all([f, ...blockers].map(fixture => fixture.dispose()));
        }
    });
    it('stops a retry before the RPC microtask once its original deadline has passed', async () => {
        const f = await fixture();
        const realNow = performance.now.bind(performance);
        let calls = 0, reads = 0, expired = false;
        try {
            f.port.readTaskResultEvidence = async (...args) => { reads++; return f.files.get(args[2].artifactId)!; };
            f.port.collectTaskResults = async () => {
                if (++calls === 1)
                    throw new ControlError('control-peer-timeout');
                expired = true;
                return f.page();
            };
            vi.spyOn(performance, 'now').mockImplementation(() => realNow() + (expired ? 67000 : 0));
            await f.collector.flush(f.runId);
            expect(calls).toBe(2);
            expect(reads).toBe(0);
            expect(readTaskResultState(f.t.h.store, f.runId)).toMatchObject({ status: 'unavailable', reason: 'task-result-rpc-timeout', revision: 0, observations: [] });
        }
        finally {
            vi.restoreAllMocks();
            await f.dispose();
        }
    });
    it('does not invent observations on missing/non-task sources and retries transport errors', async () => {
        const f = await fixture();
        try {
            f.setPage({ ...f.page(), revision: 0, nextRevision: 0, currentAttempt: 0, manifests: [] });
            await f.collector.flush(f.runId);
            expect(readTaskResultState(f.t.h.store, f.runId)).toMatchObject({ status: 'missing', observations: [] });
            f.port.collectTaskResults = async () => { throw new Error('temporary-transport'); };
            await f.collector.flush(f.runId);
            expect(readTaskResultState(f.t.h.store, f.runId)?.status).toBe('unavailable');
            f.port.collectTaskResults = async () => f.page();
            await f.collector.flush(f.runId);
            expect(readTaskResultState(f.t.h.store, f.runId)?.status).toBe('missing');
        }
        finally {
            await f.dispose();
        }
    });
    it('caches only old command refusal by executable file identity and re-discovers a changed file', async () => {
        const f = await fixture();
        try {
            const binary = join(f.t.h.root, 'optional-peer.mjs'), calls = join(f.t.h.root, 'optional-calls'), table = join(f.t.h.root, 'optional-table.json');
            await writeFile(table, '{}', { mode: 0o600 });
            // This criterion tests executable identity and refusal caching; Node startup remains covered by the paired CLI tests.
            const shellQuote = (text: string) => "'" + text.replaceAll("'", "'\\''") + "'";
            const script = (code: string) => "#!/bin/sh\n/bin/cat >/dev/null\nprintf '%s\\n' 'call' >> " + shellQuote(calls) + '\n' + code + '\n';
            await writeFile(binary, script("printf '%s' 'control-command-invalid' >&2\nexit 2"), { mode: 0o700 });
            const port = createCcloopExecutionPort({ binary, agentsTablePath: table, timeoutMs: 5000 });
            await expect(port.collectTaskResults!(f.input, 0)).rejects.toBeInstanceOf(TaskResultUnsupportedError);
            await expect(port.collectTaskResults!(f.input, 0)).rejects.toBeInstanceOf(TaskResultUnsupportedError);
            expect((await readFile(calls, 'utf8')).trim().split('\n')).toHaveLength(1);
            await writeFile(binary, script("printf '%s' " + shellQuote(JSON.stringify(f.page()))));
            await chmod(binary, 0o700);
            expect(await port.collectTaskResults!(f.input, 0)).toMatchObject({ revision: 1 });
            expect((await readFile(calls, 'utf8')).trim().split('\n')).toHaveLength(2);
            await writeFile(binary, script("printf '%s' 'control-envelope-conflict' >&2\nexit 2"));
            await chmod(binary, 0o700);
            await expect(port.collectTaskResults!(f.input, 0)).rejects.toThrow('control-peer-exit');
            await expect(port.collectTaskResults!(f.input, 0)).rejects.toThrow('control-peer-exit');
            expect((await readFile(calls, 'utf8')).trim().split('\n')).toHaveLength(4);
            await writeFile(binary, script('exec /bin/sleep 10'));
            await chmod(binary, 0o700);
            const before = Date.now();
            await expect(port.collectTaskResults!(f.input, 0)).rejects.toThrow('control-peer-timeout');
            expect(Date.now() - before).toBeLessThan(3000);
        }
        finally {
            await f.dispose();
        }
    });
});
describe('optional methods through owned profile routing', { timeout: loadScaledMs(30000) }, () => {
    it('retains evidence through the real frozen router while absent optional methods remain absent', async () => {
        const f = await fixture();
        try {
            await f.collector.stop();
            const router = createExecutionProfileRouter([resolveProfile(profileSnapshot(), f.port)]);
            const owned = router.list()[0].port;
            const collector = createTaskResultCollector({ store: f.t.h.store, resolve: () => ({ input: f.input, executionId: f.identity.executionId, port: owned }) });
            try {
                await collector.flush(f.runId);
                expect(readTaskResultState(f.t.h.store, f.runId)?.revision).toBe(1);
            }
            finally {
                await collector.stop();
            }
            const absent = createExecutionProfileRouter([resolveProfile(profileSnapshot(), f.t.fake.port)]).list()[0].port;
            expect(absent.collectTaskResults).toBeUndefined();
            expect(absent.readTaskResultEvidence).toBeUndefined();
        }
        finally {
            await f.dispose();
        }
    });
    it('deduplicates a run across two collector assemblies for the same owned store', async () => {
        const f = await fixture(), held = latch();
        let entered = 0;
        try {
            f.port.collectTaskResults = async () => { entered++; await held.promise; return f.page(); };
            const second = createTaskResultCollector({ store: f.t.h.store, resolve: () => ({ input: f.input, executionId: f.identity.executionId, port: f.port }) });
            f.collector.schedule(f.runId);
            second.schedule(f.runId);
            await tick();
            expect(entered).toBe(1);
            held.release();
            await second.flush(f.runId);
            await second.stop();
            expect(readTaskResultState(f.t.h.store, f.runId)?.revision).toBe(1);
        }
        finally {
            held.release();
            await f.dispose();
        }
    });
});
describe('collector assembly owner handover', { timeout: loadScaledMs(30000) }, () => {
    it('observes the old RPC but lets the new assembly retain the same run without an old stop cancelling it', async () => {
        const f = await fixture(), held = latch(), entered = latch();
        let second: ReturnType<typeof createTaskResultCollector> | undefined;
        try {
            f.port.collectTaskResults = async () => { entered.release(); await held.promise; return f.page(); };
            f.collector.schedule(f.runId);
            await entered.promise;
            const input = { ...f.input, claim: { ...f.input.claim, generation: 2, ownerToken: 'new-lease' } };
            const identity = { ...f.identity, generation: 2, envelopeHash: sha256Canonical(input), executionId: 'new-execution' };
            const run = f.t.body(f.runId);
            run.generation = 2;
            run.ownerToken = 'new-lease';
            run.executionId = 'new-execution';
            f.t.h.store.db.prepare('UPDATE runs SET body=? WHERE id=?').run(JSON.stringify(run), f.runId);
            const m = f.add({ ...f.manifest(), identity });
            const port = { ...f.port, collectTaskResults: async () => ({ ...f.page(), identity, manifests: [{ revision: 1, ref: m }] }) };
            second = createTaskResultCollector({ store: f.t.h.store, resolve: () => ({ input, executionId: 'new-execution', port }) });
            const flushing = second.flush(f.runId);
            await f.collector.stop();
            held.release();
            await flushing;
            expect(readTaskResultState(f.t.h.store, f.runId)).toMatchObject({ identity: { generation: 2, executionId: 'new-execution' }, revision: 1, status: 'available' });
        }
        finally {
            held.release();
            await second?.stop();
            await f.dispose();
        }
    });
    it('preserves source when shutdown wins a flush racing actual deletion', async () => {
        const f = await fixture(), held = latch(), entered = latch(), deleting = latch();
        const driver = createExecutionDriver({ ...f.t.deps, taskResults: f.collector });
        let deletion: Promise<{
            removed: boolean;
        }> | undefined;
        try {
            await f.t.until(driver, () => f.t.body(f.runId).state === 'settled');
            await f.collector.flush(f.runId);
            f.port.collectTaskResults = async () => { entered.release(); await held.promise; return f.page(); };
            f.collector.schedule(f.runId);
            await entered.promise;
            deletion = cleanupCommittedRun(f.t.h.store, f.runId, f.input.work.sourceDir, { beforeCleanup: async () => { deleting.release(); } });
            const observed = deletion.catch(e => e);
            await deleting.promise;
            await tick();
            await f.collector.stop();
            held.release();
            expect(await observed).toBeInstanceOf(Error);
            expect((await stat(f.input.work.sourceDir)).isDirectory()).toBe(true);
        }
        finally {
            held.release();
            await deletion?.catch(() => { });
            await driver.stop();
            await f.dispose();
        }
    });
});
describe('owner check at artifact registration', { timeout: loadScaledMs(30000) }, () => {
    it('registers no result artifacts when the owner changes after publication admission but before the transaction', async () => {
        const f = await fixture();
        try {
            const path = join(f.t.h.store.stateDir, 'service-lock', 'owner.json'), owner = JSON.parse(readFileSync(path, 'utf8'));
            const transaction = f.t.h.store.transaction.bind(f.t.h.store);
            let changed = false;
            f.t.h.store.transaction = action => {
                if (!changed && existsSync(join(f.t.h.store.stateDir, 'artifacts', f.m.artifactId, 'data'))) {
                    changed = true;
                    writeFileSync(path, JSON.stringify({ ...owner, nonce: 'new-at-register' }));
                }
                return transaction(action);
            };
            f.collector.schedule(f.runId);
            await f.collector.flush(f.runId);
            expect(f.t.h.store.db.prepare("SELECT id FROM artifacts WHERE id LIKE 'task-result-%'").all()).toEqual([]);
            expect(readTaskResultState(f.t.h.store, f.runId)).toMatchObject({ revision: 0, observations: [] });
        }
        finally {
            await f.dispose();
        }
    });
});
describe('last source deletion fence', { timeout: loadScaledMs(30000) }, () => {
    it('does not grant a cleanup guard by joining an ordinary read begun under the old owner', async () => {
        const f = await fixture(), held = latch(), entered = latch();
        let owner = { input: f.input, executionId: f.identity.executionId, port: f.port };
        const collector = createTaskResultCollector({ store: f.t.h.store, resolve: () => owner });
        try {
            f.port.collectTaskResults = async () => { entered.release(); await held.promise; return f.page(); };
            collector.schedule(f.runId);
            await entered.promise;
            const run = f.t.body(f.runId);
            const generation = run.generation + 1, executionId = 'replacement-execution', ownerToken = 'replacement-lease';
            f.t.h.store.db.prepare('UPDATE runs SET body=? WHERE id=?').run(JSON.stringify({ ...run, generation, executionId, ownerToken }), f.runId);
            owner = { ...owner, executionId, input: { ...f.input, claim: { ...f.input.claim, generation, ownerToken } } };
            const guard = flushTaskResults(f.t.h.store, f.runId).catch((error: unknown) => error);
            held.release();
            expect(await guard).toMatchObject({ message: 'task-result-owner-changed' });
        } finally {
            held.release();
            await collector.stop();
            await f.dispose();
        }
    });
    it.each(['active', 'new registration', 'run identity'])('defers actual removal when the final source check overlaps a change in %s', async (change) => {
        const f = await fixture(), held = latch();
        const driver = createExecutionDriver({ ...f.t.deps, taskResults: f.collector });
        // A separate store handle for the same SQLite state starts without a collector registration.
        const store = change === 'active' ? f.t.h.store : { ...f.t.h.store };
        let collector = f.collector;
        try {
            await f.t.until(driver, () => f.t.body(f.runId).state === 'settled');
            await f.collector.flush(f.runId);
            f.setPage({ ...f.page(), manifests: [] });
            const original = f.port.collectTaskResults;
            const sourceDir = f.input.work.sourceDir;
            const before = f.t.body(f.runId);
            let admissions = 0;
            const cleanup = cleanupCommittedRun(store, f.runId, sourceDir, { async admit(operation) {
                const finishing = operation();
                if (++admissions === 2) {
                    // finish() is awaiting the real lstat/realpath before it can call rm().
                    if (change === 'run identity') {
                        store.db.prepare('UPDATE runs SET body=? WHERE id=?').run(JSON.stringify({ ...before, ownerToken: 'different-owner' }), f.runId);
                    } else {
                        f.port.collectTaskResults = async (...args) => { await held.promise; return original(...args); };
                        if (change === 'new registration')
                            collector = createTaskResultCollector({ store, resolve: () => ({ input: f.input, executionId: f.identity.executionId, port: f.port }) });
                        collector.schedule(f.runId);
                    }
                }
                return finishing;
            } });
            await expect(cleanup).rejects.toThrow();
            expect((await stat(sourceDir)).isDirectory()).toBe(true);
            const pending = () => store.db.prepare("SELECT delivered FROM outbox WHERE id=? AND kind='cleanup'").get('cleanup:' + f.runId);
            expect(pending()).toEqual({ delivered: 0 });
            if (change === 'run identity')
                store.db.prepare('UPDATE runs SET body=? WHERE id=?').run(JSON.stringify(before), f.runId);
            held.release();
            expect(await cleanupCommittedRun(store, f.runId, sourceDir)).toEqual({ removed: true });
            expect(pending()).toEqual({ delivered: 1 });
        }
        finally {
            held.release();
            await collector.stop();
            await driver.stop();
            await f.dispose();
        }
    });
    it('rechecks shutdown after optional flush and immediately before rm starts', async () => {
        const f = await fixture(), driver = createExecutionDriver({ ...f.t.deps, taskResults: f.collector });
        try {
            await f.t.until(driver, () => f.t.body(f.runId).state === 'settled');
            await f.collector.flush(f.runId);
            let admissions = 0;
            await expect(cleanupCommittedRun(f.t.h.store, f.runId, f.input.work.sourceDir, { admit: async (operation) => {
                    admissions++;
                    if (admissions === 2)
                        await f.collector.stop();
                    return operation();
                } })).rejects.toThrow();
            expect((await stat(f.input.work.sourceDir)).isDirectory()).toBe(true);
        }
        finally {
            await driver.stop();
            await f.dispose();
        }
    });
});
const currentFact = (f: Awaited<ReturnType<typeof fixture>>) => (readTaskResultState(f.t.h.store, f.runId) as unknown as {
    currentAttemptFact?: unknown;
} | null)?.currentAttemptFact ?? null;
const currentFactForApi = (f: Awaited<ReturnType<typeof fixture>>) => {
    const read = (resultStore as unknown as {
        readTaskResultCurrentAttemptFact?: (store: typeof f.t.h.store, id: string) => unknown;
    }).readTaskResultCurrentAttemptFact;
    return read?.(f.t.h.store, f.runId) ?? null;
};
const setCoreAttempt = (f: Awaited<ReturnType<typeof fixture>>, attempt: number | null) => { const run = f.t.body(f.runId); run.progress = attempt === null ? null : { status: 'executing', currentAttempt: attempt, attemptsUsed: attempt, attemptsRemaining: 3, lastTransitionAt: '2026-10-10T00:00:00Z' }; f.t.h.store.db.prepare('UPDATE runs SET body=? WHERE id=?').run(JSON.stringify(run), f.runId); };
async function httpCoreReader(f: Awaited<ReturnType<typeof fixture>>) {
    const app = express();
    app.use(express.json());
    const reviews = new ReviewsWriter(f.t.h.root);
    await reviews.load();
    const accounts = join(f.t.h.root, 'result-accounts');
    const auth = quietPanelAuth(accounts);
    buildApi(app, { opts: { by: 'operator', bind: '127.0.0.1', port: 0, confirmedExternal: false, correctionsDir: f.t.h.root, repos: [] }, reviews, statics: { get: () => undefined, indexHtml: undefined, names: [] }, auth, control: { store: f.t.h.store, epoch: 'result-staging', config: { readView() { throw new Error('unneeded-config-read'); } } } } as never);
    const server = createServer(app);
    await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
    const address = server.address();
    if (!address || typeof address === 'string')
        throw new Error('no-port');
    seedUser(accounts, 'tester');
    const session = await login(`http://127.0.0.1:${address.port}`);
    return { session, close: async () => { server.closeAllConnections(); await new Promise<void>((resolve, reject) => server.close(e => e ? reject(e) : resolve())); } };
}
describe('fix round 1 bounded reference staging and attempt authority', { timeout: loadScaledMs(30000) }, () => {
    it('stages one owned reference before the next read, keeps partial cursor/history and denies both real generic GET and result-reader access', async () => {
        const f = await fixture();
        let http: Awaited<ReturnType<typeof httpCoreReader>> | undefined;
        try {
            const core = await collectInto(f.t.deps, f.t.body(f.runId));
            const coreRef = core.events[0].source;
            http = await httpCoreReader(f);
            const coreReply = await http.session.fetch(`/api/control/runs/${f.runId}/evidence/${coreRef.artifactId}`);
            expect(coreReply.status).toBe(200);
            expect(Buffer.from(await coreReply.arrayBuffer())).toEqual(await readArtifact(f.t.h.store, coreRef));
            await f.collector.flush(f.runId);
            const old = readTaskResultState(f.t.h.store, f.runId)!;
            setCoreAttempt(f, 1);
            const outputs = [1, 2, 3].map(i => { const bytes = Buffer.from(`reference-${i}`), r = f.add(bytes); return { id: `output-${i}`, path: `file-${i}`, label: `File ${i}`, origin: 'changed', status: 'available', byteLength: bytes.length, ref: r }; });
            const m2 = f.add({ ...f.manifest(2, 2), outputs });
            f.setPage({ ...f.page(), currentAttempt: 2, revision: 2, nextRevision: 2, manifests: [{ revision: 2, ref: m2 }] });
            const original = f.port.readTaskResultEvidence;
            let previous: ArtifactRef | null = null;
            let stagedBeforeNext = true;
            let partialPrivate = true;
            f.port.readTaskResultEvidence = async (...args) => {
                if (previous) {
                    const row = f.t.h.store.db.prepare('SELECT hash FROM artifacts WHERE id=?').get(previous.artifactId);
                    stagedBeforeNext &&= row?.hash === previous.hash;
                    try {
                        await readOwnedTaskResultEvidence(f.t.h.store, f.runId, 2, m2, previous);
                        partialPrivate = false;
                    }
                    catch { }
                }
                previous = args[2];
                if (args[2].artifactId === outputs[2].ref.artifactId)
                    throw new Error('late-reference-failure');
                return original(...args);
            };
            await f.collector.flush(f.runId);
            expect(stagedBeforeNext).toBe(true);
            expect(partialPrivate).toBe(true);
            expect(readTaskResultState(f.t.h.store, f.runId)).toMatchObject({ status: 'stale', revision: 1, currentAttempt: 1, observations: old.observations });
            expect(currentFact(f)).toMatchObject({ identity: f.identity, revision: 2, currentAttempt: 2 });
            expect(currentFactForApi(f)).toMatchObject({ currentAttempt: 2 });
            expect(f.t.body(f.runId).progress.currentAttempt).toBe(1);
            const staged = outputs[0].ref;
            expect(f.t.h.store.db.prepare('SELECT hash FROM artifacts WHERE id=?').get(staged.artifactId)).toEqual({ hash: staged.hash });
            const manifest = await http.session.fetch(`/api/control/runs/${f.runId}/evidence`);
            expect(manifest.status).toBe(200);
            expect((await manifest.json()).entries.some((e: {
                evidenceId: string;
            }) => e.evidenceId === staged.artifactId)).toBe(false);
            const denied = await http.session.fetch(`/api/control/runs/${f.runId}/evidence/${staged.artifactId}?hash=${staged.hash}`);
            expect(denied.status).toBe(423);
            expect(await denied.json()).toMatchObject({ error: { code: 'recovery-blocked', message: 'recovery-blocked:evidence-reference-unknown' } });
            await expect(readOwnedTaskResultEvidence(f.t.h.store, f.runId, 2, m2, staged)).rejects.toThrow();
        }
        finally {
            await http?.close();
            await f.dispose();
        }
    });
    it('checks incremental lease ownership after an asynchronous read before any further reference can be published', async () => {
        const f = await fixture();
        try {
            await f.collector.flush(f.runId);
            const old = readTaskResultState(f.t.h.store, f.runId)!;
            const execution = f.add({ changedFiles: ['second'], diffPatch: '', commandOutputs: [], stdoutStderrLog: 'second' });
            const m2 = f.add({ ...f.manifest(2, 2), executionRef: execution });
            f.setPage({ ...f.page(), currentAttempt: 2, revision: 2, nextRevision: 2, manifests: [{ revision: 2, ref: m2 }] });
            const original = f.port.readTaskResultEvidence;
            let stagedBeforeLoss = false;
            f.port.readTaskResultEvidence = async (...args) => { if (args[2].artifactId === execution.artifactId) {
                stagedBeforeLoss = f.t.h.store.db.prepare('SELECT hash FROM artifacts WHERE id=?').get(m2.artifactId)?.hash === m2.hash;
                const run = f.t.body(f.runId);
                run.ownerToken = 'lost-during-read';
                f.t.h.store.db.prepare('UPDATE runs SET body=? WHERE id=?').run(JSON.stringify(run), f.runId);
            } return original(...args); };
            await f.collector.flush(f.runId);
            expect(stagedBeforeLoss).toBe(true);
            expect(readTaskResultState(f.t.h.store, f.runId)).toMatchObject({ revision: 1, observations: old.observations });
            expect(f.t.h.store.db.prepare('SELECT id FROM artifacts WHERE id=?').get(execution.artifactId)).toBeUndefined();
            await expect(readOwnedTaskResultEvidence(f.t.h.store, f.runId, 2, m2, m2)).rejects.toThrow();
            expect(currentFactForApi(f)).toBeNull();
        }
        finally {
            await f.dispose();
        }
    });
    it.each([1, null])('keeps validated source attempt two when evidence fails and core attempt is %s', async (core) => {
        const f = await fixture();
        try {
            await f.collector.flush(f.runId);
            setCoreAttempt(f, core);
            const old = readTaskResultState(f.t.h.store, f.runId)!;
            const m2 = f.add(f.manifest(2, 2));
            f.files.delete(m2.artifactId);
            f.setPage({ ...f.page(), currentAttempt: 2, revision: 2, nextRevision: 2, manifests: [{ revision: 2, ref: m2 }] });
            await f.collector.flush(f.runId);
            expect(currentFactForApi(f)).toMatchObject({ schema: 'orca-task-result-current-attempt-v1', identity: f.identity, revision: 2, currentAttempt: 2 });
            expect(readTaskResultState(f.t.h.store, f.runId)).toMatchObject({ revision: 1, currentAttempt: 1, observations: old.observations });
        }
        finally {
            await f.dispose();
        }
    });
    it('records same-index-revision attempt growth without new reports or cursor advancement, and rejects stale/foreign/malformed facts', async () => {
        const f = await fixture();
        try {
            await f.collector.flush(f.runId);
            const old = readTaskResultState(f.t.h.store, f.runId)!;
            f.setPage({ ...f.page(), manifests: [], currentAttempt: 2 });
            await f.collector.flush(f.runId);
            expect(currentFactForApi(f)).toMatchObject({ revision: 1, currentAttempt: 2 });
            expect(readTaskResultState(f.t.h.store, f.runId)).toMatchObject({ revision: 1, observations: old.observations });
            for (const page of [{ ...f.page(), currentAttempt: 1 }, { ...f.page(), revision: 0, nextRevision: 0 }, { ...f.page(), identity: { ...f.identity, groupId: 'foreign' }, currentAttempt: 3 }, { ...f.page(), currentAttempt: -1 }]) {
                f.setPage(page);
                await f.collector.flush(f.runId);
                expect(currentFactForApi(f)).toMatchObject({ identity: f.identity, revision: 1, currentAttempt: 2 });
                expect(readTaskResultState(f.t.h.store, f.runId)?.revision).toBe(1);
            }
        }
        finally {
            await f.dispose();
        }
    });
    it('rejects obsolete owner and shutdown writes of source-attempt facts', async () => {
        for (const fence of ['lease', 'shutdown']) {
            const f = await fixture(), held = latch(), entered = latch();
            try {
                await f.collector.flush(f.runId);
                const before = currentFact(f);
                f.port.collectTaskResults = async () => { entered.release(); await held.promise; return { ...f.page(), currentAttempt: 2, manifests: [] }; };
                f.collector.schedule(f.runId);
                await entered.promise;
                if (fence === 'lease') {
                    const run = f.t.body(f.runId);
                    run.ownerToken = 'new-fact-owner';
                    f.t.h.store.db.prepare('UPDATE runs SET body=? WHERE id=?').run(JSON.stringify(run), f.runId);
                }
                else
                    await f.collector.stop();
                held.release();
                await f.collector.flush(f.runId);
                expect(currentFact(f)).toEqual(before);
            }
            finally {
                held.release();
                await f.dispose();
            }
        }
    });
    it('retains caller getter and method ownership through the driver overlay', async () => {
        const t = await driverHarness([{ taskId: 'a' }]);
        let driver: ReturnType<typeof createExecutionDriver> | undefined;
        try {
            const owner = t.deps;
            Object.defineProperty(owner, 'resolveRepository', { enumerable: true, configurable: true, get() { if (this !== owner)
                    throw new Error('wrong-getter-owner'); return function (this: unknown) { if (this !== owner)
                    throw new Error('wrong-method-owner'); return t.repo; }; } });
            const id = await t.claim();
            driver = t.driver();
            await t.until(driver, () => t.body(id).state === 'accepted');
            expect(t.body(id).state).toBe('accepted');
        }
        finally {
            await driver?.stop();
            await t.h.dispose();
        }
    });
});
