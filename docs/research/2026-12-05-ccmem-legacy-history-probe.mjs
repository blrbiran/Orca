import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';

const [legacy,current] = process.argv.slice(2).map(path => realpathSync(path));
assert.notEqual(legacy,current);
const root = realpathSync(mkdtempSync(join(tmpdir(),'ccmem-656-mixed-')));
const home=join(root,'home'), data=join(root,'store'), project=join(root,'project'), config=join(data,'config.json');
for(const dir of [home,data,project]) mkdirSync(dir,{mode:0o700});
writeFileSync(config,JSON.stringify({embedding:{enabled:false},injection:{file_based:true}}),{mode:0o600,flag:'wx'});
const env={HOME:home,PATH:process.env.PATH,TMPDIR:root,CCMEM_CONFIG_PATH:config,CCMEM_DATA_ROOT:data,CCMEM_TEST_MODE:'1',CCMEM_LAUNCHAGENT_DIR:join(root,'unused-agents'),CCMEM_LAUNCHCTL_BIN:join(root,'unused-launchctl')};
function run(repo,args,input){
  const child=spawnSync(process.execPath,['--no-warnings',join(repo,'scripts',args[0]),...args.slice(1)],{env,input,encoding:'utf8',cwd:project,timeout:10000});
  assert.equal(child.status,0,`${repo}:${args.join(' ')}: ${child.stderr}`); return child;
}
run(current,['cli.mjs','stats']);
const db=new DatabaseSync(join(data,'global.db'));
const lock=await import(join(current,'scripts/daemon/lock.mjs'));
const session='39cb2c9d-de8d-4066-94c9-018e5e111dfc';
const phrase='quokkaflux builds always use the blue runner';
try {
  const memoryId = db.prepare(`INSERT INTO memories(scope,project_key,type,content,pinned,source,trust_score,decay_status,helpful_count,unhelpful_count,last_touched_at,created_at,updated_at)
    VALUES ('global',NULL,'fact',?,1,'user_explicit',0.9,'active',0,0,?,?,?) RETURNING id`).get(phrase,Date.now(),Date.now(),Date.now()).id;
  db.prepare("INSERT INTO injection_cache(scope,rendered_text,member_ids,rendered_at) VALUES ('global',?,?,?)").run(`- ${phrase}`,JSON.stringify([memoryId]),Date.now());
  const owned = lock.acquireDaemonLock(db);
  const ownedBefore=lock.readDaemonLock(db);
  const history=()=>db.prepare('SELECT * FROM context_write_log WHERE session_id=? ORDER BY prompt_idx').all(session);
  assert.deepEqual(history(),[]);
  const reply=run(legacy,['hook.mjs','session-start'],JSON.stringify({session_id:session,cwd:project}));
  assert.match(JSON.parse(reply.stdout).hookSpecificOutput.additionalContext,/ccmem context/);
  const rows=history();
  assert.equal(rows.length,1);
  assert.deepEqual(lock.readDaemonLock(db),ownedBefore);
  assert.equal(lock.currentOwnerEpoch(db),owned.epoch);
  console.log(JSON.stringify({root,node:process.version,ownerEpochUnchanged:true,legacyHistoryRows:rows.length,history:rows.map(({prompt_idx,content_hash,written})=>({prompt_idx,content_hash,written})),stderr:reply.stderr.trim()}));
  lock.releaseDaemonLock(db,owned.credential);
} finally { db.close(); }
