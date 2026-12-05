import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {existsSync} from 'node:fs';
import {mkdir, mkdtemp, readFile, realpath, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {pathToFileURL} from 'node:url';
import {DatabaseSync} from 'node:sqlite';

const checkout = process.cwd();
const entry = pathToFileURL(join(checkout, 'src/panel/server.ts')).href;
const arm = process.argv[2];
const rootOf = (root: string) => ({state: join(root,'s'), entered: join(root,'entered'), release: join(root,'release'), peerExited: join(root,'peer-exited')});

async function child(root: string, mode: string) {
  const {createPanelServer, parsePanelArgs} = await import(entry);
  const {state} = rootOf(root);
  const env = {HOME: root, ORCA_CONTROL_DIR: join(root,'accounts'), ORCA_CORRECTIONS_DIR: join(root,'corrections'), ORCA_VAULT_DIR: join(root,'vaults'), ORCA_AGENTS_TABLE: join(root,'agents.json'), ORCA_CCLOOP_BIN: join(root,'peer')};
  const opts = parsePanelArgs(['--by','fixture','--port','0','--repo',`fixture=${join(root,'repo')}`,'--dist',join(root,'web'),'--control-state-dir',state,'--control-wake-ms','60000'],env);
  const panel = await createPanelServer(opts, env);
  process.once('SIGTERM', () => process.stdout.write('SIGNAL_RECEIVED\n'));
  process.stdout.write('READY\n');
  if (mode === 'direct') {
    process.stdin.once('data', () => {
      process.stdout.write('DIRECT_REQUESTED\n');
      void panel.close().then(() => process.stdout.write('CLOSED\n'), error => {console.error(error); process.exitCode = 1;});
    });
  } else {
    void panel.closed.then(() => process.stdout.write('CLOSED\n'));
  }
}

async function run(mode: 'direct'|'term'|'kill') {
  const root = await realpath(await mkdtemp(join(tmpdir(),`opc-${mode}-`)));
  const {state,entered,release,peerExited} = rootOf(root);
  for (const d of ['repo','web','corrections']) await mkdir(join(root,d),{mode:0o700});
  await writeFile(join(root,'web','index.html'),'<!doctype html><title>isolated</title>',{mode:0o600});
  await writeFile(join(root,'agents.json'),'{}',{mode:0o600});
  await writeFile(join(root,'peer'),`#!${process.execPath}\n${String.raw`const {writeFileSync,existsSync}=require('node:fs');
const {setTimeout:delay}=require('node:timers/promises');
(async()=>{let input='';for await(const c of process.stdin)input+=c;
if(process.argv[2]!=='control'||process.argv[3]!=='capabilities'||JSON.parse(input).agent!==null)throw Error('unexpected peer call');
writeFileSync(ENTER,'listAgents',{mode:0o600});
const deadline=Date.now()+12000;
while(!existsSync(RELEASE)){if(Date.now()>deadline)throw Error('barrier deadline');await delay(15);}
writeFileSync(EXIT,'returning',{mode:0o600});
process.stderr.write('fixture-catalog-unavailable\n');process.exitCode=2;
})().catch(e=>{console.error(e);process.exitCode=1;});`.replace('ENTER',JSON.stringify(entered)).replace('RELEASE',JSON.stringify(release)).replace('EXIT',JSON.stringify(peerExited))}`,{mode:0o700});
  const proc = spawn(process.execPath,['--import','tsx',new URL(import.meta.url).pathname,'child',root,mode], {cwd:checkout,env:{PATH:process.env.PATH,HOME:root,TMPDIR:'/tmp'},stdio:['pipe','pipe','pipe']});
  let out='',err='';
  proc.stdout.setEncoding('utf8').on('data', c=>out+=c);
  proc.stderr.setEncoding('utf8').on('data', c=>err+=c);
  let done=false;
  const exit=new Promise<{code:number|null,signal:NodeJS.Signals|null}>(resolve=>proc.once('close',(code,signal)=>{done=true;resolve({code,signal});}));
  async function until(condition:()=>boolean,label:string) {
    const deadline=Date.now()+8000;
    while(!condition()) {
      if(Date.now()>deadline||done) throw Error(`${mode} ${label}; stdout=${out}; stderr=${err}`);
      await delay(15);
    }
  }
  try {
    await until(()=>out.includes('READY\n')&&existsSync(entered),'real pump has not entered listAgents');
    const owner=join(state,'service-lock','owner.json');
    assert.ok(existsSync(owner));
    assert.ok(!existsSync(peerExited));
    if(mode==='direct') {
      proc.stdin.end('close\n');
      await until(()=>out.includes('CLOSED\n'),'close has not returned');
      assert.ok(!existsSync(owner),'direct close released the lock before the pass returned');
      assert.ok(!existsSync(peerExited));
    } else if (mode==='term') {
      assert.ok(proc.kill('SIGTERM'));
      await until(()=>out.includes('SIGNAL_RECEIVED\n'),'signal not handled');
      assert.ok(existsSync(owner));
      assert.ok(!out.includes('CLOSED\n'));
    } else {
      assert.ok(proc.kill('SIGKILL'));
      assert.deepEqual(await exit,{code:null,signal:'SIGKILL'});
      assert.ok(!out.includes('CLOSED\n'));
      assert.ok(existsSync(owner),'kill left lock owner for recovery');
    }
    await writeFile(release,'release',{mode:0o600,flag:'wx'});
    if(mode==='kill') {
      const deadline=Date.now()+8000;
      while(!existsSync(peerExited)) { if(Date.now()>deadline) throw Error('orphan fixture peer did not exit'); await delay(15); }
    }
    const observed=await exit;
    if(mode!=='kill') { assert.deepEqual(observed,{code:0,signal:null}); assert.ok(out.includes('CLOSED\n')); }
    assert.ok(existsSync(peerExited));
    const db=new DatabaseSync(join(state,'control.sqlite'),{readOnly:true});
    let receipts;
    try { receipts=db.prepare("SELECT count(*) AS n FROM commands WHERE verb='shutdown'").get()!.n; } finally { db.close(); }
    const closedDatabase=err.split('\n').filter(line=>/database is not open/i.test(line));
    assert.equal(receipts,mode==='term'?1:0);
    if(mode==='direct') assert.ok(closedDatabase.length>0,'late store access not observed'); else assert.deepEqual(closedDatabase,[]);
    await writeFile(join(root,'stdout.log'),out,{mode:0o600});
    await writeFile(join(root,'stderr.log'),err,{mode:0o600});
    console.log(JSON.stringify({mode,root,observed,receipts,pump:await readFile(entered,'utf8'),closedDatabase}));
  } finally {
    if(!existsSync(release)) await writeFile(release,'cleanup',{mode:0o600,flag:'wx'});
    if(!done) proc.kill('SIGKILL');
    await exit;
  }
}
if(arm==='child') await child(process.argv[3]!,process.argv[4]!);
else for(const mode of ['direct','term','kill'] as const) await run(mode);
