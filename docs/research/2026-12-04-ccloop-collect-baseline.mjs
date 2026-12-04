import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';

const cli = realpathSync(process.argv[2]);
const arena = realpathSync(mkdtempSync(join(tmpdir(), 'ccloop-654-eval-')));
const state = join(arena, 'run');
const control = join(state, 'control');
const home = join(arena, 'home');
for (const dir of [state, control, home]) mkdirSync(dir, { mode: 0o700 });
const env = { HOME: home, XDG_CONFIG_HOME: join(home, '.config'), CODEX_HOME: join(home, '.codex'), CCLOOP_CACHE_DIR: join(arena, 'cache'), PATH: process.env.PATH, TMPDIR: arena };
const sha = value => createHash('sha256').update(value).digest('hex');
const amount = { tokens: 1, activeMs: 1, attempts: 1, sessions: 1 };
const contract = {
  objective: { taskId: 'task-1', goal: 'work', successCondition: 'done', nonGoals: [] },
  context: { repoPath: state, targetPaths: ['src'], relevantDocs: [], buildTestCommands: ['true'], constraints: [] },
  executionPolicy: { autonomyLevel: 'L2', maxAttempts: 1, perAttemptTimeoutMs: 1000, totalRuntimeBudgetMs: 1000, tokenBudget: 1, worktreeRequired: true, partialOutcomeRecoveryWindowMs: 0 },
  safetyPolicy: { allowlistPaths: [], denylistPaths: [], maxFilesTouched: 1, humanGateConditions: [] },
  verification: { verifierType: 'command', requiredChecks: ['true'], rejectOn: ['failure'], evidenceRequired: [] },
  escalationAndExit: { escalationTargets: [], pauseOn: [], stopOn: [], terminalStates: ['succeeded', 'blocked_waiting_human', 'exhausted', 'cancelled', 'failed'] },
};
const input = {
  protocol: 3, claim: { groupId: 'group-1', workItemId: 'work-1', taskId: 'task-1', runId: 'run-1', generation: 1, graphVersion: 1, targetVersion: 1,
    commandId: 'command-1', configHash: 'a'.repeat(64), agent: { agent: 'codex', model: 'fixture', contextWindow: 'agent-default' }, grant: { work: amount, handoff: amount }, ownerToken: 'owner-1' },
  contractHash: 'b'.repeat(64), inputCheckpoint: null,
  work: { kind: 'loop', contract, targetRepo: state, base: 'main', sourceDir: state },
};
const events = [];
const observations = {};
const tokens = n => ({ tokens: n, activeMs: n, attempts: n === 0 ? 0 : 1, sessions: n === 0 ? 0 : 1 });
const count = 10000;
for (let i = 1; i <= count; i++) {
  const id = `obs-${i}`;
  events.push({ runId: 'run-1', generation: 1, eventSeq: i, bucket: 'work', cumulative: i === count - 1 ? null : tokens(i === 1 ? 0 : i),
    source: { artifactId: id, hash: sha(id) } });
  observations[id] = { hash: sha(`observation-${i}`), eventSeq: i };
}
const stored = JSON.stringify({ protocol: 1, nextSeq: count + 1, totals: { work: tokens(count), handoff: tokens(0) }, events, observations });
writeFileSync(join(control, 'usage.json'), stored, { mode: 0o600, flag: 'wx' });
const info = JSON.parse(readFileSync(resolve(cli, '..', 'build-info.json'), 'utf8'));
console.log(JSON.stringify({ arena, commit: info.commit, node: process.version, platform: process.platform, arch: process.arch, inputBytes: Buffer.byteLength(stored) }));
const results = new Map([[0, []], [9990, []]]);
const samples = Number(process.argv[3] ?? 15);
for (let i = -2; i < samples; i++) for (const afterSeq of i % 2 === 0 ? [0, 9990] : [9990, 0]) {
  const start = performance.now();
  const child = spawnSync(process.execPath, [cli, 'control', 'collect', '--agents', join(arena, 'absent-agents.json')], {
    cwd: arena, env, input: JSON.stringify({ input, afterSeq }), maxBuffer: 16 * 1024 * 1024,
  });
  const elapsed = performance.now() - start;
  assert.equal(child.status, 0, child.stderr?.toString());
  const report = JSON.parse(child.stdout.toString());
  assert.deepEqual(report.events, events.slice(afterSeq));
  assert.equal(report.candidate, null);
  assert.equal(report.terminal, null);
  if (i === 0) writeFileSync(join(arena, `collect-after-${afterSeq}.json`), child.stdout, { mode: 0o600, flag: 'wx' });
  if (i >= 0) results.get(afterSeq).push({ elapsed, bytes: child.stdout.length, events: report.events.length });
}
for (const [afterSeq, rows] of results) {
  rows.sort((a,b) => a.elapsed-b.elapsed);
  const p = q => Number(rows[Math.ceil(q * rows.length)-1].elapsed.toFixed(2));
  console.log(JSON.stringify({ afterSeq, samples, outputBytes: rows[0].bytes, events: rows[0].events, p50Ms: p(0.5), p95Ms: p(0.95) }));
}
