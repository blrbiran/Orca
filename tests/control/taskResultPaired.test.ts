import { describe, it, expect, afterAll } from 'vitest';
import { existsSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { latestRequestForRun } from '../../src/control/stopIntent.js';
import { readTaskResultState, readOwnedTaskResultEvidence } from '../../src/control/taskResultStore.js';
import { flushTaskResults } from '../../src/control/taskResultCollector.js';
import { readStartEnvelope } from '../../src/control/executionDriver.js';
import { readRunResults } from '../../src/panel/taskResults.js';
import { ccloopWorlds, realBinary, raw, startGroup, until, workRuns } from './fixtures/ccloopWorld.js';
import { loadScaledMs } from '../helpers/loadScale.js';
// Ruling (session 4de777f4, 2026-10-17, the human authorized rewriting these two criteria): the build is no longer
// matched against two hardcoded /private/tmp paths, which made both criteria red in every gate. Only the historical
// ab824d1 build refuses task results; every build ORCA_CCLOOP_BIN names today carries the transport, so it is paired.
// Ruling: human 2026-11-17 (test pruning) -- the fixed-pin (ab824d1) branches are removed: that build no longer exists
// (/private/tmp/orca-d9-ccloop-ab824d1 is gone), so they were dead code. The paired half is unique and stays.
const worlds = ccloopWorlds({ rootPrefix: 'orca-task-result-paired-', epochPrefix: 'epoch-result-paired-' });
afterAll(worlds.removeRoots);

// Ruling (session c151418a, 2026-12-04): replace the two fixed sleeps with phase gates, not weaker assertions.
async function pairedWorld(phase: 'verify' | 'execute') {
    const w = await worlds.world([{ taskId: 'a', targetPaths: ['shared.txt'] }], { a: { files: { 'shared.txt': 'A\n' } } });
    const gate = join(w.root, phase);
    const codex = w.agentsTable.installations.codex;
    const [node, fake, ...args] = codex.command as string[];
    codex.command = [node, fileURLToPath(new URL('./fixtures/gated-fake-codex.mjs', import.meta.url)), fake, phase, gate, ...args];
    await writeFile(w.table, JSON.stringify(w.agentsTable));
    return { w, gate, release: () => writeFile(`${gate}.release`, 'release', { mode: 0o600 }) };
}

// Default and feature are deliberately separate native gates/environments; neither changes the package pin.
describe.skipIf(!realBinary)('result optional transport exact build', { timeout: loadScaledMs(120000) }, () => {
    worlds.relocateHome('orca-task-result-paired-home-');
    it('proves live saved results before a terminal candidate using the exact selected CLI', async () => {
        const { w, gate, release } = await pairedWorld('verify');
        const runtime = await w.boot();
        try {
            await startGroup(runtime, w.repoId);
            runtime.startPump(50);
            await until(() => workRuns(runtime).some(r => r.body.executionId !== null), 30000, 'accepted run');
            const run = workRuns(runtime)[0];
            {
                try {
                    await until(() => readTaskResultState(runtime.store, run.runId)?.observations.some(o => o.verification === 'in-progress') === true, 30000, 'real live verifier start');
                }
                catch (error) {
                    const saved = readTaskResultState(runtime.store, run.runId);
                    console.error('paired diagnostic', JSON.stringify({ saved, phase: workRuns(runtime)[0]?.body.state, calls: w.calls() }));
                    throw error;
                }
                await until(() => existsSync(`${gate}.ready`), 30000, 'fake verifier is waiting for release');
                const live = readTaskResultState(runtime.store, run.runId)!;
                expect(live).toMatchObject({ status: 'available', revision: 2, currentAttempt: 1 });
                const now = workRuns(runtime)[0].body;
                expect(now.state).toBe('accepted');
                const input = readStartEnvelope(runtime.store, now as never);
                const core = await runtime.port.collect(input, now.highWater);
                expect(core.candidate).toBeNull();
                expect(core.terminal).toBeNull();
                const execution = live.observations[0], output = execution.manifest.outputs.find(o => o.path === 'shared.txt')!;
                expect((await readOwnedTaskResultEvidence(runtime.store, run.runId, 1, execution.manifestRef, output.ref!)).toString()).toBe('A\n');
                expect(existsSync(`${gate}.release`)).toBe(false);
                await release();
                await until(() => workRuns(runtime)[0]?.body.state === 'settled', 60000, 'paired business settlement');
                await flushTaskResults(runtime.store, run.runId);
                expect(readTaskResultState(runtime.store, run.runId)?.observations.map(o => o.verification)).toEqual(['unavailable', 'in-progress', 'passed']);
            }
            expect(w.calls()).toEqual(['plan', 'execute', 'verify']);
            expect(workRuns(runtime)[0].body).toMatchObject({ state: 'settled', recoverable: true });
            expect(await runtime.shutdown()).toBe(true);
        }
        finally {
            try { await release(); } finally { await w.teardown(); }
        }
    });
    it('proves actual pre-verifier handoff not-run on feature',async()=>{
        const { w, gate, release } = await pairedWorld('execute');
        const runtime = await w.boot();
        try {
            await startGroup(runtime, w.repoId);
            runtime.startPump(50);
            await until(() => existsSync(`${gate}.ready`), 30000, 'real execute before handoff');
            const run = workRuns(runtime)[0];
            const stopped = await runtime.service.handoffStop(raw(runtime, 'result4-handoff', 'handoff-stop', {}));
            expect(stopped).toMatchObject({ result: { kind: 'handoff-stopped' } });
            await until(() => latestRequestForRun(runtime.store, run.body.groupId, run.runId)?.state === 'collecting', 30000, 'ccloop latched handoff request');
            await release();
            await until(()=>workRuns(runtime)[0]?.body.state==='settled-recoverable',60000,'actual post-execute handoff settlement');await flushTaskResults(runtime.store,run.runId);
            const saved=readTaskResultState(runtime.store,run.runId);const view=await readRunResults(runtime.store,run.runId,{epoch:runtime.epoch});
            {expect(saved?.observations.map(o=>o.verification)).toEqual(['unavailable','not-run']);expect(view.attempts[0].verification).toBe('not-run');expect(view.attempts[0].snapshotRevision).toBe(1);const execution=saved!.observations[0],boundary=saved!.observations[1];expect(boundary.manifest.outputs).toEqual(execution.manifest.outputs);expect(boundary.manifest.executionRef).toEqual(execution.manifest.executionRef);expect(JSON.parse((await readOwnedTaskResultEvidence(runtime.store,run.runId,1,boundary.manifestRef,boundary.manifest.verificationRef!)).toString())).toEqual({schema:'ccloop-task-result-verification-not-run-v1',attempt:1,status:'not-run'});const output=boundary.manifest.outputs.find(o=>o.path==='shared.txt')!;expect((await readOwnedTaskResultEvidence(runtime.store,run.runId,1,boundary.manifestRef,output.ref!)).toString()).toBe('A\n');}
            expect(w.calls()).toEqual(['plan','execute']);expect(workRuns(runtime)[0].body).toMatchObject({state:'settled-recoverable',recoverable:true});expect(await runtime.shutdown()).toBe(true);
        } finally {
            try { await release(); } finally { await w.teardown(); }
        }
    });

});
