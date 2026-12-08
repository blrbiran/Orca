// Real-SSH push bench for syncskill (Orca #644): old (pre-batching) vs new build, multiplex on/off, N skills.
// Remote = OrbStack VM over its real sshd (loopback proxy, so this is the low-latency floor, not a WAN figure).
// Everything local lives under a fresh temp dir; everything remote under /home/orcasmoke/ssbench-* (removed per push).
// Run (session 67427850, 2026-12-08): build two syncskill checkouts (git clone --local; checkout 9e3b3f1 and fdfe1b0;
// npm run build), then
//   SS_OLD_DIST=<old>/dist/index.js SS_NEW_DIST=<new>/dist/index.js node docs/research/2026-12-08-syncskill-real-ssh-push.mjs
// Env: BENCH_N (1,10,30), BENCH_ROUNDS (3), BENCH_BUILDS (old,new), BENCH_MUX (on,off), BENCH_KEEP.
// Needs the OrbStack VM orca-linux-smoke-20261012 with rsync installed (apt-get install rsync, done 2026-12-08).
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync, readFileSync, rmSync, chmodSync, mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const here = mkdtempSync(join(tmpdir(), 'ssbench-'));
const realRsync = spawnSync('/bin/sh', ['-c', 'command -v rsync'], { encoding: 'utf8' }).stdout.trim();
const shim = join(here, 'shim');
mkdirSync(shim, { recursive: true });
const sshCfg = join(here, 'ssh_config');
writeFileSync(sshCfg, `Host ssvm
  Hostname 127.0.0.1
  Port 32222
  User orcasmoke@orca-linux-smoke-20261012
  IdentityFile /Users/biran/.orbstack/ssh/id_ed25519
  IdentitiesOnly yes
  UserKnownHostsFile /Users/biran/.orbstack/ssh/known_hosts
  ProxyCommand '/Applications/OrbStack.app/Contents/Frameworks/OrbStack Helper.app/Contents/MacOS/OrbStack Helper' ssh-proxy-fdpass 501 /Users/biran
`);
writeFileSync(join(shim, 'ssh'), `#!/bin/sh\nprintf 'ssh %s\\n' "$*" >> "$BENCH_LOG"\nexec /usr/bin/ssh -F '${sshCfg}' "$@"\n`);
writeFileSync(join(shim, 'rsync'), `#!/bin/sh\nprintf 'rsync %s\\n' "$*" >> "$BENCH_LOG"\nexec '${realRsync}' "$@"\n`);
chmodSync(join(shim, 'ssh'), 0o755); chmodSync(join(shim, 'rsync'), 0o755);

const remote = (cmd) => spawnSync('/usr/bin/ssh', ['-F', sshCfg, 'ssvm', cmd], { encoding: 'utf8' });
const counts = (process.env.BENCH_N ?? '1,10,30').split(',').map(Number);
const rounds = Number(process.env.BENCH_ROUNDS ?? 3);
const results = [];
for (const build of (process.env.BENCH_BUILDS ?? 'old,new').split(',')) {
  const dist = process.env[`SS_${build.toUpperCase()}_DIST`];
  if (!dist) throw new Error(`set SS_${build.toUpperCase()}_DIST`);
  for (const mux of (process.env.BENCH_MUX ?? 'on,off').split(',')) {
    for (const n of counts) {
      const samples = []; let calls = null; let remoteCount = null;
      for (let r = 0; r < rounds; r++) {
        const root = mkdtempSync(join(here, 'run-'));
        const home = join(root, 'home'); mkdirSync(home);
        const syncDir = join(root, 'sync'); mkdirSync(join(syncDir, 'skills'), { recursive: true });
        const log = join(root, 'calls.log'); writeFileSync(log, '');
        const rroot = `/home/orcasmoke/ssbench-${build}-${mux}-${n}-${r}-${process.pid}`;
        const mk = remote(`mkdir -p ${rroot}/repo ${rroot}/agents/claude`);
        if (mk.status !== 0) throw new Error(mk.stderr);
        const names = Array.from({ length: n }, (_, i) => `s${i}`);
        writeFileSync(join(syncDir, 'config.json'), JSON.stringify({ version: 1, conflict_resolution: 'manual', agents: {}, links: {}, sources: {},
          servers: { vm: { host: 'ssvm', remote_repo: `${rroot}/repo`, remote_agents: { claude: `${rroot}/agents/claude` }, skills: { include: names } } } }));
        for (const name of names) { mkdirSync(join(syncDir, 'skills', name)); writeFileSync(join(syncDir, 'skills', name, 'SKILL.md'), `# ${name}\n`); }
        const env = { PATH: `${shim}:/usr/local/bin:/usr/bin:/bin`, HOME: home, TMPDIR: '/tmp', BENCH_LOG: log, SYNCSKILL_SSH_MULTIPLEX: mux };
        const t0 = performance.now();
        const run = spawnSync(process.execPath, [dist, '--sync-dir', syncDir, '--json', 'push', 'vm', '-y'], { encoding: 'utf8', env });
        samples.push(performance.now() - t0);
        if (run.status !== 0) throw new Error(`${build}/${mux}/${n}: rc=${run.status}\n${run.stdout}\n${run.stderr}`);
        const lines = readFileSync(log, 'utf8').split('\n').filter(Boolean);
        calls = { ssh: lines.filter((l) => l.startsWith('ssh ')).length, rsync: lines.filter((l) => l.startsWith('rsync ')).length };
        const ls = remote(`ls ${rroot}/repo/skills 2>/dev/null | wc -l; ls ${rroot}/agents/claude | wc -l`);
        remoteCount = ls.stdout.trim().split('\n').map(Number);
        remote(`rm -r -- ${rroot}`);
        if (!process.env.BENCH_KEEP) rmSync(root, { recursive: true, force: true }); else console.log("kept", root);
      }
      samples.sort((a, b) => a - b);
      const row = { build, mux, n, p50ms: Math.round(samples[Math.floor(samples.length / 2)]), minms: Math.round(samples[0]), maxms: Math.round(samples.at(-1)), ...calls, remoteSkills: remoteCount };
      results.push(row); console.log(JSON.stringify(row));
    }
  }
}
if (!process.env.BENCH_KEEP) rmSync(here, { recursive: true, force: true });
