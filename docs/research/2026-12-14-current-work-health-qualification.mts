import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import express from 'express';
import { buildControlPollFixture } from '../../tests/control/fixtures/controlPollPerformance.ts';
import { installControlReadCounters } from '../../tests/control/fixtures/controlReadCounters.ts';
import { buildControlSocketApp, bindControlSocket, controlSocketPath } from '../../src/panel/controlSocket.ts';
import { controlErrorBody } from '../../src/panel/controlErrors.ts';
import { requestOverSocket } from '../../src/entry/socketClient.ts';
import { advanceGroupMembership } from '../../src/control/groupMembershipBackfill.ts';

// Orca #646, session 0a258309. Synthetic private socket, no production reads. Run from the candidate checkout.
const exec = promisify(execFile);
assert.equal(process.version, 'v22.23.4');
const root = await realpath(await mkdtemp('/tmp/owhq-'));
const home = join(root, 'home');
await mkdir(home, { mode: 0o700 });
const local = { HOME: home, XDG_CONFIG_HOME: join(home, '.config'), ORCA_PANEL_DIR: join(root, 'panel'), ORCA_CONTROL_DIR: root,
  ORCA_PROJECTS_FILE: join(root, 'projects.json'), ORCA_AGENTS_TABLE: join(root, 'agents.json'), ORCA_LAUNCH_AGENTS_DIR: join(root, 'LaunchAgents'),
  CCLOOP_CACHE_DIR: join(root, 'cache'), CCMEM_DATA_ROOT: join(root, 'ccmem') };
Object.assign(process.env, local);
const childEnv = { ...local, PATH: process.env.PATH, TMPDIR: '/tmp', ORCA_CCLOOP_BIN: process.env.ORCA_CCLOOP_BIN };
assert(childEnv.ORCA_CCLOOP_BIN);
console.log(JSON.stringify({ root, node: process.version, commit: execFileSync('/usr/bin/git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim() }));
const number = (xs: Iterable<number>) => [...xs].reduce((a, b) => a + b, 0);
const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
const arms = [ ['base', 0, 0], ['ordinary-200', 200, 0], ['ordinary-2000', 2000, 0], ['debug-normal', 0, 200],
  ['debug-ambiguous', 0, 200], ['selected-runs', 0, 200], ['archived-blockers', 200, 200] ] as const;
const wanted = process.argv.slice(2);
for (const [name, archives, extra] of arms) {
  if (wanted.length > 0 && !wanted.includes(name)) continue;
  process.env.ORCA_PERFORMANCE_ROOT = join(root, name);
  const fixture = await buildControlPollFixture({ liveGroups: 4, archivedGroups: archives, tasksPerGroup: 3, now: 1_000_000_000 }, root);
  const { store, service } = fixture, { db } = store;
  const add = db.prepare('INSERT INTO groups(id,revision,graph_version,body) VALUES(?,1,1,?)');
  const run = db.prepare('INSERT INTO runs(id,group_id,work_item_id,generation,active,body) VALUES (?,?,?,?,0,?)');
  const block = db.prepare("INSERT INTO recovery_blockers(id,group_id,scope,code,body) VALUES (?,?,'group','fixture','{\"evidenceIds\":[]}')");
  const prior = JSON.parse(String(db.prepare("SELECT body FROM runs WHERE group_id='live-000' LIMIT 1").get()!.body));
  store.transaction(() => {
    db.prepare("UPDATE scheduler_wakes SET delivered=1 WHERE group_id LIKE 'archive-%'").run();
    if (name.startsWith('ordinary')) for (const groupId of fixture.archivedGroupIds) for (let generation = 1; generation <= 3; generation++) {
      const runId = `run-${groupId}-${generation}`;
      run.run(runId, groupId, 't00', generation, JSON.stringify({ ...prior, groupId, runId, generation }));
    }
    for (let i = 0; i < extra; i++) {
      if (name.startsWith('debug-')) {
        const id = `sysdebug-ladder-cold-${i}`;
        add.run(id, JSON.stringify({ groupId: id, status: 'done', archived: { at: 110, actor: 'human' }, systemDebug: {
          source: { kind: 'ladder', groupId: `unrelated-${i}`, taskId: 't00', runId: null }, stackOn: null, inputHash: '0'.repeat(64),
          settled: name === 'debug-ambiguous' ? { state: 'archived', at: 111, detail: 'valid note with NUL \0' } : null,
        } }));
      } else if (name === 'selected-runs') {
        const runId = `inactive-${i}`;
        run.run(runId, 'live-000', 't00', i + 2, JSON.stringify({ ...prior, runId, generation: i + 2 }));
      } else if (name === 'archived-blockers') block.run(`block-${i}`, fixture.archivedGroupIds[i]!);
    }
  });
  for (let i = 0; i < 32; i++) if (advanceGroupMembership(store).kind === 'ready') break;
  assert.equal(db.prepare('SELECT complete FROM derived_group_membership_state').get()?.complete, 1);
  const plan = db.prepare('EXPLAIN QUERY PLAN SELECT group_id,run_id,scope,code,body FROM recovery_blockers WHERE group_id=?').all('live-000');
  assert(plan.some(row => String(row.detail).includes('SEARCH recovery_blockers USING INDEX recovery_blockers_by_group')));

  const app = express();
  let oldPeer = false;
  const requests: string[] = [];
  app.use((req, res, next) => {
    requests.push(req.path.slice('/api/control/'.length));
    if (oldPeer && req.path === '/api/control/work-health-v2') res.status(404).json(controlErrorBody('route-not-found', 'old peer fixture'));
    else next();
  });
  app.use(buildControlSocketApp({ store, service, epoch: 'health-qualification', openMembershipRead: 'verified-membership-snapshot',
    config: { async readView() { throw new Error('unexpected config read'); } } }));
  const socket = await bindControlSocket(app, controlSocketPath(store.stateDir));
  if (!('close' in socket)) throw new Error(JSON.stringify(socket));
  const read = async (v2: boolean) => {
    const reply = await requestOverSocket({ socketPath: socket.path, method: 'GET', path: v2 ? 'work-health-v2' : 'work-health', client: 'cli', timeoutMs: 10_000, rejectIncompleteResponse: true });
    assert.equal(reply.status, 200, JSON.stringify(reply.body));
    const body = reply.body as Record<string, unknown>;
    assert.equal(body.openGroups, 4);
    assert.equal(body.blockers, 0);
    if (v2) {
      assert.equal(body.schema, 'orca-control-work-health-v2');
      assert.equal(body.blockersIncomplete, false);
      assert(!('totalGroups' in body));
    } else assert.equal(body.totalGroups, archives + 4);
  };
  const cli = async (v2: boolean) => {
    oldPeer = !v2;
    requests.length = 0;
    const reply = await exec(process.execPath, ['--disable-warning=ExperimentalWarning','--import','tsx','src/cli.ts','status','--json','--control-state-dir',store.stateDir], { env: childEnv, timeout: 15_000 });
    assert(JSON.parse(reply.stdout).body.checks.some((r: {subject:string}) => r.subject === 'work'));
    assert.deepEqual(requests.filter(p => p.startsWith('work-health') || p === 'summary' || p === 'recovery'), v2 ? ['work-health-v2'] : ['work-health-v2', 'work-health']);
    oldPeer = false;
  };
  try {
    const out: Record<string, unknown> = { arm: name, plan, archives, extra };
    for (const [kind, call] of [['socket', read], ['cli', cli]] as const) {
      await call(false); await call(true);
      const arm = [[], []] as [number[], number[]];
      for (let i = 0; i < 5; i++) for (const v2 of i % 2 ? [true, false] : [false, true]) {
        const start = performance.now(); await call(v2); arm[Number(v2)]!.push(performance.now() - start);
      }
      out[kind] = arm.map(xs => ({ p50: median(xs), samples: xs }));
    }
    const counts = [];
    for (const v2 of [false, true]) {
      const trace = installControlReadCounters(store);
      try {
        await read(v2);
        const observation = trace.snapshot();
        const groupParses = [...observation.groupParses];
        const cold = number(groupParses.filter(([k]) => k.startsWith('groups:archive-')).map(([,v]) => v));
        if (v2 && name.startsWith('ordinary')) assert.equal(cold, 0);
        if (v2) assert(!observation.executions.some(({sql}) => sql === 'SELECT group_id,kind FROM scheduler_wakes WHERE delivered=0 ORDER BY rowid'));
        counts.push({ v2, statements: observation.executions.length, cold, debugParses: number(groupParses.filter(([k]) => k.startsWith('groups:sysdebug-')).map(([,v])=>v)),
          selectedRunParses: number([...observation.parses].filter(([k]) => k.startsWith('runs:live-000:')).map(([,v]) => v)) });
      } finally { trace.restore(); }
    }
    console.log(JSON.stringify({ ...out, counts }));
  } finally { await socket.close(); await fixture.dispose(); }
}
