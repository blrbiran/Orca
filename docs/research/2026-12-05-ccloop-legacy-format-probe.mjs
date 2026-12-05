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
const { canonicalHash } = await import(resolve(cli, '..', 'src', 'control', 'protocol.js'));
const f = join(control, 'accepted.json');
const record = { protocol: 1, envelopeHash: canonicalHash(input), executionId: 'exec-fixture', configHash: input.claim.configHash, generation:1, acceptedAt:'2026-12-05T00:00:00.000Z', launch:'sealed', worker:null };
const info = JSON.parse(readFileSync(resolve(cli, '..', 'build-info.json'), 'utf8'));
console.log(JSON.stringify({arena, commit:info.commit, node:process.version}));
for (const [arm, selected] of [['legacy',{}],['accepted-format',{storageFormat:'future-v1'}],['sidecar',{}]]) {
  if (arm === 'sidecar') writeFileSync(join(control,'storage-format.json'),JSON.stringify({storageFormat:'future-v1'}),{mode:0o600,flag:'wx'});
  writeFileSync(f,JSON.stringify({...record,...selected}),{mode:0o600});
  for (const [method,payload] of [['collect',{input,afterSeq:0}],['inspect',input]]) {
    const child=spawnSync(process.execPath,[cli,'control',method,'--agents',join(arena,'absent-agents.json')],{cwd:arena,env,input:JSON.stringify(payload),encoding:'utf8',timeout:10000});
    assert.equal(child.status,arm==='accepted-format'?1:0,child.stderr);
    if (arm==='accepted-format') {assert.equal(child.stdout,'');assert.equal(child.stderr.trim(),'control-accepted-invalid');}
    console.log(JSON.stringify({arm,method,status:child.status,stdout:child.stdout.trim(),stderr:child.stderr.trim()}));
  }
}
