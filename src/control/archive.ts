import { TASK_RESULT_SOURCE_EXCLUSIONS } from './taskResultProtocol.js';
import { createHash, randomUUID } from "node:crypto";
import { constants, createWriteStream, lstatSync, realpathSync } from "node:fs";
import { link, mkdir, rename, lstat, open, readdir, readlink, realpath, rm, unlink } from "node:fs/promises";
import type { FileHandle } from "node:fs/promises";
import type { BigIntStats } from "node:fs";
import { join, relative, isAbsolute, dirname, basename } from "node:path";
import { pipeline } from "node:stream/promises";
import { Transform } from "node:stream";
import type { ControlStore } from "./store.js";
import type { ArtifactRef, StopProof } from "./types.js";
import { ControlError } from "./errors.js";
import { privateDirectory, assertRegular } from "./paths.js";
import { idSchema } from "./schema.js";
import { readRun } from "./runRecord.js";
import { captureSnapshot } from "./snapshot.js";
export interface ArchiveDependencies {
 assertHeld?:()=>void;
 beforePublish?:()=>void;
 afterCopy?:(path:string)=>Promise<void>;
 syncFile?:(file:FileHandle)=>Promise<void>;
 admit?<T>(operation:()=>Promise<T>):Promise<T>;
 beforeDuplicateRead?:()=>Promise<void>;
 /** fsync of a directory on the publication path (default: open it and `handle.sync()`, off the event loop). */
 syncDirectory?:(path:string)=>Promise<void>;
}
export interface TreeEntry {path:string;kind:"file"|"directory"|"symlink";mode:number;ref?:ArtifactRef;target?:string}
export function within(root:string,path:string):boolean {const rel=relative(root,path);return rel===""||(!rel.startsWith("..")&&!isAbsolute(rel));}
async function syncDirectoryAsync(path:string):Promise<void> {
 const handle=await open(path,"r");try {await handle.sync();} finally {await handle.close();}
}
/**
 * #644 R9-4 C3 (spec 2026-12-09-archive-publish-cost-design.md §6): `staging` and `artifacts` are walked root-to-leaf by
 * `privateDirectory` once per store; later uses `lstat` only the leaf and require the remembered (dev, ino) of a real
 * directory. Any mismatch (a symlink, another directory, a missing one) runs the full walk again, which alone throws, and
 * its result replaces the remembered identity. An ancestor of stateDir swapped after open is not re-detected here: the
 * store holds the service lock for stateDir and the chain was validated at open.
 */
const storeDirectories=new WeakMap<ControlStore,Map<string,{path:string;dev:bigint;ino:bigint}>>();
function storeDirectory(store:ControlStore,name:"staging"|"artifacts"):string {
 let known=storeDirectories.get(store);if(!known)storeDirectories.set(store,known=new Map());
 const cached=known.get(name);
 if(cached) {
  try {const stat=lstatSync(cached.path,{bigint:true});if(!stat.isSymbolicLink()&&stat.isDirectory()&&stat.dev===cached.dev&&stat.ino===cached.ino)return cached.path;}
  catch(error) {if((error as NodeJS.ErrnoException).code!=="ENOENT")throw error;}
 }
 const path=privateDirectory(join(store.stateDir,name));const stat=lstatSync(path,{bigint:true});
 known.set(name,{path,dev:stat.dev,ino:stat.ino});return path;
}
interface FileIdentity {dev:string;ino:string;size:string;mtimeNs:string;ctimeNs:string}
function fileIdentity(stat:BigIntStats):FileIdentity {
 return {dev:String(stat.dev),ino:String(stat.ino),size:String(stat.size),mtimeNs:String(stat.mtimeNs),ctimeNs:String(stat.ctimeNs)};
}
/**
 * Tester #230 (plan 2026-11-10 follow-up B, T1): which artifact and which check refused it, as `<artifactId>:<check>`.
 * data-missing: the id's directory has no data file; read-changed: the data file changed while it was hashed; nlink: it is
 * not one regular file with one link; hash-row / hash-file: the registered row / the published file holds another hash;
 * parent-changed / identity-changed: the id's directory / its data file changed between the hash and the registration.
 */
function idConflict(id:string,check:"data-missing"|"read-changed"|"nlink"|"hash-row"|"hash-file"|"parent-changed"|"identity-changed"):ControlError {
 return new ControlError("artifact-id-conflict",`${id}:${check}`);
}
function sameFileIdentity(left:FileIdentity,right:FileIdentity):boolean {
 return left.dev===right.dev&&left.ino===right.ino&&left.size===right.size&&left.mtimeNs===right.mtimeNs&&left.ctimeNs===right.ctimeNs;
}
function checkedDirectoryIdentity(root:string,dir:string):FileIdentity {
 const stat=lstatSync(dir,{bigint:true});
 if(stat.isSymbolicLink())throw new ControlError("control-path-symlink");
 if(!stat.isDirectory())throw new ControlError("control-path-not-directory");
 const canonical=realpathSync(dir);
 if(canonical!==dir||dirname(canonical)!==root||!within(root,canonical))throw new ControlError("control-path-symlink");
 return fileIdentity(stat);
}
async function observeDuplicate(root:string,dir:string,path:string,id:string,deps:ArchiveDependencies):Promise<{parentIdentity:FileIdentity;identity:FileIdentity;hash:string}|null> {
 let parentIdentity:FileIdentity;
 try {parentIdentity=checkedDirectoryIdentity(root,dir);}
 catch(error) {if((error as NodeJS.ErrnoException).code==="ENOENT")return null;throw error;}
 let handle:FileHandle;
 try {handle=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW);}
 catch(error) {if((error as NodeJS.ErrnoException).code==="ENOENT")throw idConflict(id,"data-missing");throw error;}
 try {
  const before=fileIdentity(await handle.stat({bigint:true}));
  await deps.beforeDuplicateRead?.();
  const hash=createHash("sha256");
  for await(const bytes of handle.createReadStream({autoClose:false}))hash.update(bytes);
  const after=fileIdentity(await handle.stat({bigint:true}));
  if(!sameFileIdentity(before,after))throw idConflict(id,"read-changed");
  return {parentIdentity,identity:after,hash:hash.digest("hex")};
 } finally {await handle.close();}
}
function currentIdentity(path:string,id:string):FileIdentity {
 const stat=lstatSync(path,{bigint:true});
 if(!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1n)throw idConflict(id,"nlink");
 return fileIdentity(stat);
}
/**
 * Tester #229: publications of one artifact id queue in this process, so two runs sharing base blobs never both observe
 * the duplicate and then race the rename/registration. The queue is process-local; a second writer process is still
 * outside it (the artifact row and immutable file checks remain the cross-process guard).
 */
const publishTails = new Map<string, Promise<void>>();
/**
 * Tester #468 (spec 2026-11-24 artifact reclamation, "Human rulings and implementation notes"): every id this process has
 * begun to publish (a new one, a duplicate it reuses, a restore), noted before the first await. A writer may hold the ref
 * only in memory until it persists the row that names it; the panel's artifact reclamation never deletes these.
 */
const publishedIds = new Set<string>();
export function publishedArtifactIds(): ReadonlySet<string> { return publishedIds; }
/** A new publication `captureTree` registers with the rest of its tree (C5): renamed into `artifacts/<id>`, no row yet. */
interface Pending {id:string;hash:string;destination:string}
async function publish(store:ControlStore,id:string,temp:string,hash:string,deps:ArchiveDependencies,fast=false,pending?:Pending[]):Promise<ArtifactRef> {
 publishedIds.add(id);
 const prior = publishTails.get(id) ?? Promise.resolve();
 let release!: () => void;
 const gate = new Promise<void>((resolve) => { release = resolve; });
 const chained = prior.then(() => gate);
 publishTails.set(id, chained);
 try { await prior; return await publishOnce(store, id, temp, hash, deps, fast, pending); }
 finally { release(); if (publishTails.get(id) === chained) publishTails.delete(id); }
}
function registerRow(store:ControlStore,id:string,hash:string,destination:string):void {
 const old=store.db.prepare("SELECT hash FROM artifacts WHERE id=?").get(id);
 if(old && old.hash!==hash) throw idConflict(id,"hash-row");
 store.db.prepare("INSERT INTO artifacts VALUES (?,?,?) ON CONFLICT(id) DO NOTHING").run(id,hash,JSON.stringify({path:relative(store.stateDir,destination)}));
}
/** The fast duplicate path (§6 C1): content already published under its row's hash, confirmed on disk. */
async function alreadyPublished(store:ControlStore,id:string,hash:string,deps:ArchiveDependencies):Promise<ArtifactRef|null> {
 const artifactsRoot=storeDirectory(store,"artifacts"),dir=join(artifactsRoot,id),destination=join(dir,"data");
 if(store.db.prepare("SELECT hash FROM artifacts WHERE id=?").get(id)?.hash!==hash)return null;
 let duplicate:Awaited<ReturnType<typeof observeDuplicate>>=null;
 try {duplicate=await observeDuplicate(artifactsRoot,dir,destination,id,deps);}
 catch(error) {if(!(error instanceof ControlError&&error.detail===`${id}:data-missing`))throw error;}
 if(!duplicate)return null;
 if(duplicate.hash!==hash)throw idConflict(id,"hash-file");
 deps.beforePublish?.();
 return {artifactId:id,hash};
}
/**
 * Tester #657: content a tree capture or `archiveFile` would publish as `sha256-<hash>` may already be stored as ccloop's
 * `evidence-<hash>` (a run's report copies its candidate's evidence before the archive walks `<sourceDir>/control/evidence`,
 * which holds the same files). Reuse that row, confirmed on disk as the fast duplicate path confirms its own id, instead of
 * storing the bytes a second time. Readers read by ref and reclamation holds whatever id a manifest names, so either id is
 * correct; a row whose bytes cannot be confirmed falls back to publishing `sha256-<hash>`, the behaviour before #657.
 * Only this direction can reuse: `writeArtifact` stores the id its caller names (a ccloop report's `evidence-<hash>`
 * reference is read by that id), so bytes stored first as `sha256-<hash>` would be stored again under it. A report's
 * evidence is collected before its run is archived, so that order is not the observed one; sharing bytes across ids
 * would need hard links, which every reader refuses (`nlink` must be 1).
 */
async function reuseEvidence(store:ControlStore,hash:string,deps:ArchiveDependencies):Promise<ArtifactRef|null> {
 const id="evidence-"+hash;publishedIds.add(id);
 try {return await alreadyPublished(store,id,hash,deps);}
 catch(error) {if(error instanceof ControlError)return null;throw error;}
}
/** Fsync the temp file, move it into a fresh staged directory as `data`, and return that directory. */
async function stageTemp(store:ControlStore,temp:string,deps:ArchiveDependencies):Promise<string> {
 const handle=await open(temp,"r");try {await (deps.syncFile??(file=>file.sync()))(handle);}finally{await handle.close();}
 const stagedDir=join(storeDirectory(store,"staging"),randomUUID());await mkdir(stagedDir,{mode:0o700});
 await rename(temp,join(stagedDir,"data"));
 return stagedDir;
}
interface StagedPublication {id:string;hash:string;stagedDir:string;artifactsRoot:string;dir:string;destination:string}
/**
 * Adopt one staged publication: reuse a matching artifact, restore bytes a row lost, or rename the directory into place
 * and record its row. The staged directory is fsynced by the caller (single: immediately; batch: with its siblings before
 * any rename). The caller owns its removal.
 */
async function adoptStaged(store:ControlStore,staged:StagedPublication,deps:ArchiveDependencies,pending?:Pending[]):Promise<ArtifactRef> {
 const {id,hash,stagedDir,artifactsRoot,dir,destination}=staged;
 const ref={artifactId:id,hash};
 const syncDirectory=deps.syncDirectory??syncDirectoryAsync;
 const admit=<T>(operation:()=>Promise<T>)=>deps.admit?deps.admit(operation):operation();
 const register=()=>store.transaction(()=>{deps.assertHeld?.();registerRow(store,id,hash,destination);});
 let restored=false;
 for(;;) {
  let duplicate:Awaited<ReturnType<typeof observeDuplicate>>;
  try {duplicate=await observeDuplicate(artifactsRoot,dir,destination,id,deps);}
  catch(error) {
   // Tester #469 (spec 2026-11-24 revision, "poisoned write"): a registered row whose `data` file is gone would refuse every
   // later write of the same content id. The bytes being written carry the row's own hash, so they restore the file. A
   // directory with no row and no `data` stays the data-missing conflict.
   if(!(error instanceof ControlError&&error.detail===`${id}:data-missing`)||store.db.prepare("SELECT hash FROM artifacts WHERE id=?").get(id)?.hash!==hash)throw error;
   restored=await admit(async()=>{
    checkedDirectoryIdentity(artifactsRoot,dir);
    try {await link(join(stagedDir,"data"),destination);}
    catch(linkError) {if((linkError as NodeJS.ErrnoException).code==="EEXIST")return false;throw linkError;}
    await unlink(join(stagedDir,"data"));await syncDirectory(dir);return true;
   });
   if(restored)break;
   continue;
  }
  if(duplicate) {
   if(duplicate.hash!==hash)throw idConflict(id,"hash-file");
   await admit(async()=>{
    if(!sameFileIdentity(duplicate.parentIdentity,checkedDirectoryIdentity(artifactsRoot,dir)))throw idConflict(id,"parent-changed");
    if(!sameFileIdentity(duplicate.identity,currentIdentity(destination,id)))throw idConflict(id,"identity-changed");
    register();
   });
   break;
  }
  const published=await admit(async()=>{
   try {await rename(stagedDir,dir);}
   catch(error) {
    if(["EEXIST","ENOTEMPTY"].includes((error as NodeJS.ErrnoException).code??""))return false;
    throw error;
   }
   if(pending)pending.push({id,hash,destination});else {await syncDirectory(artifactsRoot);register();}
   return true;
  });
  if(published)break;
 }
 // #644 R9-4 C4: a new publication's bytes were hashed as they were written and fsynced; reading them back re-reads the
 // page cache and proves nothing the fsync did not. The restore path, which links bytes into an existing directory, keeps it.
 if(restored)await readArtifact(store,ref);
 return ref;
}
async function publishOnce(store:ControlStore,id:string,temp:string,hash:string,deps:ArchiveDependencies,fast:boolean,pending?:Pending[]):Promise<ArtifactRef> {
 idSchema.parse(id);
 const artifactsRoot=storeDirectory(store,"artifacts"),dir=join(artifactsRoot,id),destination=join(dir,"data");
 // #644 R9-4 C1 (spec §6): content already published under its row's hash is confirmed on disk (observeDuplicate: the id
 // directory's identity, one regular `data` file whose bytes hash to the row) and reused with no fsync, no staged
 // directory and no transaction; the unsynced temp goes with withTemp. A gone directory or `data` falls through to the
 // path below (which restores or republishes). No admit/assertHeld here: nothing is written, and a fenced-out writer is
 // still stopped at the archive's admitted manifest write and outbox persist, which name this ref.
 if(fast) {const duplicate=await alreadyPublished(store,id,hash,deps);if(duplicate)return duplicate;}
 const syncDirectory=deps.syncDirectory??syncDirectoryAsync;
 const stagedDir=await stageTemp(store,temp,deps);
 // #644 R9-4 C2 (spec §2, §6): the durable state is the data file's bytes, its entry in the staged directory (fsynced
 // before that directory becomes artifacts/<id> by rename), and <id>'s entry in artifacts; then the row. Fsyncs that only
 // made the removal of scratch entries in staging durable are gone (a lost one leaves a staging entry, which the staging
 // sweep removes at open; this relies on rename being atomic across a crash, as on journaled ext4 and APFS).
 try {
  await syncDirectory(stagedDir);deps.beforePublish?.();
  return await adoptStaged(store,{id,hash,stagedDir,artifactsRoot,dir,destination},deps,pending);
 } finally {await rm(stagedDir,{recursive:true,force:true});}
}
/**
 * #644 R10-B (spec 2026-12-09-archive-publish-cost-design.md §8): a tree capture stages every file, then fsyncs every
 * staged directory concurrently, then renames them all -- the crash matrix is "a staged directory is fsynced before it is
 * renamed to artifacts/<id>", the same one the single path has. The single publish keeps its own sequence.
 * Tester #657: files with the same bytes in one tree share one id; the first is published and the rest take its ref,
 * rather than each being staged, fsynced and then re-hashed as a duplicate of the first.
 */
async function publishBatch(store:ControlStore,items:Array<{temp:string;id:string;hash:string}>,deps:ArchiveDependencies,pending:Pending[]):Promise<Map<string,ArtifactRef>> {
 const syncDirectory=deps.syncDirectory??syncDirectoryAsync;
 const artifactsRoot=storeDirectory(store,"artifacts");
 const refs=new Map<string,ArtifactRef>();
 const staged:StagedPublication[]=[];
 try {
  const queued=new Set<string>();
  for(const {temp,id,hash} of items) {
   if(queued.has(id))continue;
   queued.add(id);publishedIds.add(id);
   const duplicate=await reuseEvidence(store,hash,deps)??await alreadyPublished(store,id,hash,deps);
   if(duplicate) {refs.set(id,duplicate);continue;}
   const stagedDir=await stageTemp(store,temp,deps);
   staged.push({id,hash,stagedDir,artifactsRoot,dir:join(artifactsRoot,id),destination:join(artifactsRoot,id,"data")});
  }
  await Promise.all(staged.map((entry)=>syncDirectory(entry.stagedDir)));
  for(const entry of staged) {deps.beforePublish?.();refs.set(entry.id,await adoptStaged(store,entry,deps,pending));}
  return refs;
 } finally {await Promise.all(staged.map((entry)=>rm(entry.stagedDir,{recursive:true,force:true})));}
}
/** C5: one `artifacts` fsync, then one transaction for every row a tree capture published. */
async function registerPending(store:ControlStore,pending:Pending[],deps:ArchiveDependencies):Promise<void> {
 if(pending.length===0)return;
 await (deps.syncDirectory??syncDirectoryAsync)(storeDirectory(store,"artifacts"));
 const register=async()=>store.transaction(()=>{deps.assertHeld?.();for(const entry of pending)registerRow(store,entry.id,entry.hash,entry.destination);});
 await (deps.admit?deps.admit(register):register());
}
/**
 * Tester #364 (a): a temp file in staging/ is removed whatever happens to its publication. After a successful one it was
 * renamed away and the removal finds nothing; after a failed one (a copy, an open or an fsync that threw) it would leak.
 */
async function withTemp<T>(temp:string,work:()=>Promise<T>):Promise<T> {
 try {return await work();} finally {await rm(temp,{force:true});}
}
export async function writeArtifact(store:ControlStore,id:string,bytes:Buffer,deps:ArchiveDependencies={}):Promise<ArtifactRef> {
 idSchema.parse(id);const temp=join(storeDirectory(store,"staging"),randomUUID());
 return withTemp(temp,async()=>{
  const fd=await open(temp,"wx",0o600);try{await fd.writeFile(bytes);}finally{await fd.close();}
  return publish(store,id,temp,createHash("sha256").update(bytes).digest("hex"),deps);
 });
}
export async function archiveFile(store:ControlStore,path:string,deps:ArchiveDependencies={}):Promise<ArtifactRef> {
 return (await copyAndPublish(store,path,deps)).ref;
}
/**
 * The source is copied into staging while hashed; `head` is its first 1 KiB from that stream (the LFS check, C4) and
 * `identity` the opened file's (dev, ino, size, mtimeNs, ctimeNs) before the copy (captureTree's change pass, C6).
 * The caller owns `temp`: a single publication wraps it in `withTemp`, a tree capture cleans up after the batch.
 */
async function copyToTemp(store:ControlStore,path:string):Promise<{temp:string;hash:string;head:Buffer;identity:FileIdentity}> {
 const temp=join(storeDirectory(store,"staging"),randomUUID());
 const hash=createHash("sha256");let head=Buffer.alloc(0);
 const source=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW);
 const stat=await source.stat({bigint:true});if(!stat.isFile()){await source.close();throw new ControlError("archive-not-regular");}
 try {
  await pipeline(source.createReadStream({autoClose:false}),new Transform({transform(chunk:Buffer,_enc,done){hash.update(chunk);if(head.length<1024)head=Buffer.concat([head,chunk.subarray(0,1024-head.length)]);done(null,chunk);}}),createWriteStream(temp,{flags:"wx",mode:0o600}));
 }catch(error) {
  // Tester #364 (a): a failed copy leaves its temp here; the caller only owns a temp this function returned.
  await rm(temp,{force:true}).catch(()=>{});
  throw error;
 }finally{await source.close();}
 return {temp,hash:hash.digest("hex"),head,identity:fileIdentity(stat)};
}
async function copyAndPublish(store:ControlStore,path:string,deps:ArchiveDependencies):Promise<{ref:ArtifactRef;head:Buffer;identity:FileIdentity}> {
 const copied=await copyToTemp(store,path);
 return withTemp(copied.temp,async()=>({ref:await reuseEvidence(store,copied.hash,deps)??await publish(store,"sha256-"+copied.hash,copied.temp,copied.hash,deps,true),head:copied.head,identity:copied.identity}));
}
/**
 * Tester #469: the row is present and the bytes are gone -- the id's directory, or its `data` file, does not exist. Named
 * (`artifact-data-missing:<id>`) so a view can show the evidence as missing; a raw ENOENT read as control-internal-error.
 */
function missingData(id:string,error:unknown):never {
 if((error as NodeJS.ErrnoException|null)?.code==="ENOENT") throw new ControlError("artifact-data-missing",id);
 throw error;
}
/**
 * Tester #469/#723: the one rule for what an evidence reference resolves to without reading its bytes. `missing`: the row
 * is gone (artifact gc, artifactReclaim.ts, deletes the row with the bytes while runs keep their references) or the row is
 * there and its directory or `data` file is gone. `invalid`: the id is not an id, or the row holds another hash or no hash
 * -- tampering, never absence. `stored`: the row holds the hash; a reference that names only an id (`hash` null: a handoff
 * request's or recovery blocker's evidence) takes the row's. A stat, no hashing; resolveEvidence adds the bytes' hash.
 */
export type EvidenceRowState={state:"stored";hash:string}|{state:"missing"}|{state:"invalid"};
export function evidenceRowState(store:ControlStore,artifactId:string,hash:string|null):EvidenceRowState {
 if(!idSchema.safeParse(artifactId).success) return {state:"invalid"};
 const row=store.db.prepare("SELECT hash FROM artifacts WHERE id=?").get(artifactId);
 if(row===undefined) return {state:"missing"};
 const stored=String(row.hash);
 if(!/^[a-f0-9]{64}$/.test(stored)||(hash!==null&&stored!==hash)) return {state:"invalid"};
 try{lstatSync(join(store.stateDir,"artifacts",artifactId,"data"));}
 catch(error){if((error as NodeJS.ErrnoException).code==="ENOENT") return {state:"missing"};}
 return {state:"stored",hash:stored};
}
/** evidenceRowState with the bytes read and re-hashed: bytes that hash otherwise are invalid; bytes gone since are missing. */
export async function resolveEvidence(store:ControlStore,artifactId:string,hash:string|null):Promise<{state:"present";hash:string;bytes:Buffer}|{state:"missing"}|{state:"invalid"}> {
 const row=evidenceRowState(store,artifactId,hash);
 if(row.state!=="stored") return row;
 try{return {state:"present",hash:row.hash,bytes:await readArtifact(store,{artifactId,hash:row.hash})};}
 catch(error){
  // Between the stat and the read the row or bytes can be reclaimed (missing); the bytes can only hash otherwise (invalid).
  if(error instanceof ControlError&&(error.code==="artifact-data-missing"||error.code==="artifact-not-found")) return {state:"missing"};
  if(error instanceof ControlError&&error.code==="artifact-hash-mismatch") return {state:"invalid"};
  throw error;
 }
}
export async function readArtifact(store:ControlStore,ref:ArtifactRef):Promise<Buffer> {
 idSchema.parse(ref.artifactId);
 const row=store.db.prepare("SELECT hash FROM artifacts WHERE id=?").get(ref.artifactId);
 if(!row) throw new ControlError("artifact-not-found");
 if(row.hash!==ref.hash) throw new ControlError("artifact-hash-mismatch");
 const dir=join(store.stateDir,"artifacts",ref.artifactId);
 for(const path of [join(store.stateDir,"artifacts"),dir]) if((await lstat(path).catch(error=>missingData(ref.artifactId,error))).isSymbolicLink()) throw new ControlError("control-path-symlink");
 const path=join(dir,"data");try{assertRegular(path);}catch(error){missingData(ref.artifactId,error);}
 const fd=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW).catch(error=>missingData(ref.artifactId,error));let bytes:Buffer;try{bytes=await fd.readFile();}finally{await fd.close();}
 if(createHash("sha256").update(bytes).digest("hex")!==ref.hash) throw new ControlError("artifact-hash-mismatch");return bytes;
}
export async function captureTree(store:ControlStore,root:string,prefix:string,missing:string[],deps:ArchiveDependencies={},exclude:string[]=[]):Promise<TreeEntry[]> {
 const result:TreeEntry[]=[];const observations:{path:string;identity?:FileIdentity;target?:string;mtimeMs:number;mode:number;children?:string[]}[]=[];
 const pending:Pending[]=[];
 // #644 R10-B: every file is copied to a temp and published in one batch after the walk, so all staged-directory fsyncs
 // run concurrently and before any rename into artifacts/. `copies` is cleaned whatever the walk or the batch does.
 const copies:Array<{temp:string;id:string;hash:string}>=[];
 const files:TreeEntry[]=[];
 const children=async(dir:string)=>(await readdir(dir)).sort().filter(name=>!exclude.includes(relative(root,join(dir,name))));
 const containsExclusion=(dir:string)=>exclude.some(path=>path.startsWith(relative(root,dir)+'/'));
 async function walk(dir:string):Promise<void> {
  for(const name of (await readdir(dir)).sort()) {
   const path=join(dir,name);const rel=relative(root,path);
   if(exclude.includes(rel)) continue;
   const stat=await lstat(path);const entry={path:rel,mode:stat.mode&0o777};
   if(stat.isSymbolicLink()) {const target=await readlink(path);result.push({...entry,kind:"symlink",target});observations.push({path,target,mtimeMs:stat.mtimeMs,mode:stat.mode});}
   else if(stat.isDirectory()) {
    result.push({...entry,kind:"directory"});
    if(name===".git") {missing.push("nested-git:"+prefix+rel);continue;}
    observations.push({path,mtimeMs:stat.mtimeMs,mode:stat.mode,...(containsExclusion(path)?{children:await children(path)}:{})});await walk(path);
   } else if(stat.isFile()) {
    const {temp,hash,head,identity}=await copyToTemp(store,path);
    const ref={artifactId:"sha256-"+hash,hash};
    copies.push({temp,id:ref.artifactId,hash});result.push({...entry,kind:"file",ref});files.push(result[result.length-1]!);
    observations.push({path,identity,mtimeMs:stat.mtimeMs,mode:stat.mode});await deps.afterCopy?.(path);
    // An unresolved LFS pointer is not the bytes needed for reconstruction.
    if(stat.size<1024 && head.toString().startsWith("version https://git-lfs.github.com/spec/v1")) missing.push("lfs-pointer:"+prefix+rel);
   } else missing.push("special:"+prefix+rel);
  }
 }
 // C5: a tree's new publications are registered together once the walk is done; a walk that throws leaves their
 // directories without rows, the rename-then-register crash state a later publication of the same content adopts.
 const before=(await lstat(root)).mtimeMs;
 try {
  await walk(root);
  const refs=await publishBatch(store,copies,deps,pending);
  for(const file of files)file.ref=refs.get(file.ref!.artifactId)!;
 } finally {await Promise.all(copies.map((copy)=>rm(copy.temp,{force:true})));}
 await registerPending(store,pending,deps);
 for(const seen of observations) {
  try {
   const stat=await lstat(seen.path);
   if((seen.children?JSON.stringify(await children(seen.path))!==JSON.stringify(seen.children):stat.mtimeMs!==seen.mtimeMs) || stat.mode!==seen.mode || (seen.identity && !sameFileIdentity(seen.identity,fileIdentity(await lstat(seen.path,{bigint:true})))) || (seen.target!==undefined && await readlink(seen.path)!==seen.target)) missing.push("changed:"+prefix+relative(root,seen.path));
  }catch{missing.push("changed:"+prefix+relative(root,seen.path));}
 }
 if((await lstat(root)).mtimeMs!==before) missing.push("changed:"+prefix);
 return result;
}
export async function archiveRun(store:ControlStore,input:{runId:string;sourceDir:string;repoDir:string;stopProof:StopProof|null},deps:ArchiveDependencies={}):Promise<{artifacts:ArtifactRef[];snapshot:ArtifactRef|null;missing:string[]}> {
 const run=readRun(store,input.runId);const source=await realpath(input.sourceDir),repo=await realpath(input.repoDir);
 privateDirectory(input.sourceDir);privateDirectory(input.repoDir);
 if((await lstat(input.sourceDir)).isSymbolicLink() || (await lstat(input.repoDir)).isSymbolicLink()) throw new ControlError("control-path-symlink");
 if(within(source,store.stateDir) || !within(source,repo) || basename(source)!==run.runId || source===repo) throw new ControlError("archive-source-invalid");
 const sourceStat=await lstat(source,{bigint:true});
 const sourceIdentity={dev:String(sourceStat.dev),ino:String(sourceStat.ino),birthtimeNs:String(sourceStat.birthtimeNs)};
 const missing:string[]=[];
 if(!input.stopProof || !input.stopProof.isolated || input.stopProof.executionId!==run.executionId || input.stopProof.generation!==run.generation) missing.push("stop-unconfirmed");
 // Multi-directory projects spec §11.6: ccloop puts one result repository per extra directory at <sourceDir>/repos/<key>,
 // beside the primary's <sourceDir>/repo. Both are git working trees ccloop owns, not source evidence; walking them would
 // file every extra `.git` as nested-git and leave every multi-directory checkpoint partial.
 // Change-sized runs spec 2026-11-19 §5.4.1 (P0, O7): ccloop's kept or retained attempt worktrees (and their extra
 // directories) live under run/; they are working trees, not logs, and the attempt's content is in the snapshot.
 const logs=await captureTree(store,source,"",missing,deps,[relative(source,repo),relative(source,join(source,"repos")),"run/worktrees","run/dirs",...TASK_RESULT_SOURCE_EXCLUSIONS]);
 const snapshot=await captureSnapshot(store,repo,missing,deps);
 const manifest={version:1,runId:run.runId,sourceIdentity,logs,snapshot,missing};
 const bytes=Buffer.from(JSON.stringify(manifest));const archive=await writeArtifact(store,"archive-"+createHash("sha256").update(bytes).digest("hex"),bytes,deps);
 const artifacts=[...logs.flatMap(e=>e.ref?[e.ref]:[]),archive,snapshot];
 const persist=async()=>store.transaction(()=>{
  store.db.prepare("INSERT INTO outbox VALUES (?, 'archive', ?, 0) ON CONFLICT(id) DO NOTHING").run("archive:"+archive.artifactId,JSON.stringify({runId:run.runId,sourceDir:source,sourceIdentity,repoDir:repo,runsRoot:dirname(source),artifacts,snapshot,missing}));
 });
 await (deps.admit?deps.admit(persist):persist());
 return {artifacts,snapshot,missing};
}
