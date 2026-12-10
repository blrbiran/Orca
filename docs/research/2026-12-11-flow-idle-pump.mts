import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
const [root, repo, binary] = process.argv.slice(2);
const fromRepo = (path: string) => import(pathToFileURL(join(repo, path)).href);
const { assembleControlRuntime } = await fromRepo('src/panel/controlAssembly.ts');
const { resolveControlOptions } = await fromRepo('src/panel/controlOptions.ts');
const { listRunsWithOpenWork } = await fromRepo('src/flow/store.ts');
const table = join(root, 'agents.json');
writeFileSync(table, JSON.stringify({schema: 'ccloop-agents-table-v1', installations: {}}), {flag:'wx',mode:0o600});
const stateDir = join(root, 'state');
const env = { PATH: process.env.PATH, HOME: join(root, 'home'), XDG_CONFIG_HOME: join(root, 'xdg'), ORCA_CONTROL_DIR: root, ORCA_VAULT_DIR: join(root, 'vaults'), ORCA_CCLOOP_BIN: binary, ORCA_AGENTS_TABLE: table, CCLOOP_CACHE_DIR: join(root, 'ccloop-cache'), CCMEM_DATA_ROOT: join(root, 'ccmem') };
const {rejection, ...control} = resolveControlOptions([], env, [], {controlStateDir: stateDir});
assert.equal(rejection, null); assert.equal(control.stateDir, stateDir);
const runtime = await assembleControlRuntime({control,repos:[],epoch:'r14-idle',env});
assert.ok(runtime?.flow);
try {
 assert.deepEqual(listRunsWithOpenWork(runtime.store), []);
 const samples: number[] = [];
 for (let i=0;i<12;i++) {
   const t=performance.now(); await runtime.pump(); samples.push(performance.now()-t);
 }
 assert.deepEqual(listRunsWithOpenWork(runtime.store), []);
 samples.sort((a,b)=>a-b);
 console.log(JSON.stringify({passes:samples.length,p50:samples[Math.ceil(samples.length*.5)-1],p95:samples[Math.ceil(samples.length*.95)-1]}));
} finally {
 assert.equal(await runtime.shutdown(), true);
}
