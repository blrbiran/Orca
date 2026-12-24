import { describe,it,expect } from "vitest";
import { link, mkdir, rename, readFile, readdir, writeFile, stat, symlink, utimes } from "node:fs/promises";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { archiveFile,archiveRun,readArtifact,writeArtifact } from "../../src/control/archive.js";
import { verifySnapshot } from "../../src/control/snapshot.js";
import { archiveCase, git } from "./fixtures/archive.js";
import { openTestStore } from "./fixtures/store.js";
import { createAdmissionGate } from "../../src/control/admissionGate.js";
import { loadScaledMs } from "../helpers/loadScale.js";
const latch=()=>{let release!:()=>void;const promise=new Promise<void>(resolve=>{release=resolve;});return {promise,release};};
describe("independent evidence archive",{timeout:loadScaledMs(30000)},()=>{
 it("reads every original log after the complete source directory has moved",async()=>{
  const h=await archiveCase();try{
   const result=await archiveRun(h.store,{runId:h.claim.runId,sourceDir:h.sourceDir,repoDir:h.repoDir,stopProof:h.stopProof});
   expect(result.missing).toEqual([]);await rename(h.sourceDir,h.sourceDir+"-retained");
   await verifySnapshot(h.store,result.snapshot!);
   const contents=await Promise.all(result.artifacts.map(ref=>readArtifact(h.store,ref)));
   for(const file of ["stdout.log","stderr.log","usage.json","verification.log","contract.json","config.json"]) expect(contents.some(b=>b.equals(Buffer.from("raw "+file+"\n")))).toBe(true);
   for(let i=0;i<contents.length;i++) expect(createHash("sha256").update(contents[i]).digest("hex")).toBe(result.artifacts[i].hash);
  }finally{await h.dispose();}
 });
 it("leaves the extra directories' result repositories out of the source capture",async()=>{
  const h=await archiveCase();try{
   for(const key of ["beta","notes"]){
    const result=join(h.sourceDir,"repos",key);await mkdir(result,{recursive:true});git(result,"init","-q");
    await writeFile(join(result,"package.json"),"{\"version\":\"0.2.0\"}\n");git(result,"add",".");git(result,"commit","-qm",key);
   }
   const archived=await archiveRun(h.store,{runId:h.claim.runId,sourceDir:h.sourceDir,repoDir:h.repoDir,stopProof:h.stopProof});
   expect(archived.missing).toEqual([]);
   const manifestRef=archived.artifacts.find(ref=>ref.artifactId.startsWith("archive-"))!;
   const manifest=JSON.parse((await readArtifact(h.store,manifestRef)).toString()) as {logs:Array<{path:string}>};
   expect(manifest.logs.some(entry=>entry.path==="repos"||entry.path.startsWith("repos/"))).toBe(false);
  }finally{await h.dispose();}
 });
 // Change-sized runs spec 2026-11-19 §5.4.1 (P0-3, O7): a kept or retained attempt worktree lives under <sourceDir>/run;
 // filing it as logs published a whole live tree file by file. Mutation M3.1: drop both exclusions -> logs under
 // run/worktrees and run/dirs (and the .git file's linked worktree marker), red.
 it("a kept or retained attempt worktree under run/ is not archived as logs",async()=>{
  const h=await archiveCase();try{
   const run=join(h.sourceDir,"run");
   await mkdir(join(run,"worktrees","attempt-1"),{recursive:true});await mkdir(join(run,"dirs","attempt-1","k"),{recursive:true});
   await writeFile(join(run,"state.json"),"{}\n");
   await writeFile(join(run,"worktrees","attempt-1","big.txt"),"tree file\n");
   await writeFile(join(run,"worktrees","attempt-1",".git"),"gitdir: /elsewhere/.git/worktrees/attempt-1\n");
   await writeFile(join(run,"dirs","attempt-1","k","x.txt"),"extra tree file\n");
   const archived=await archiveRun(h.store,{runId:h.claim.runId,sourceDir:h.sourceDir,repoDir:h.repoDir,stopProof:h.stopProof});
   const manifestRef=archived.artifacts.find(ref=>ref.artifactId.startsWith("archive-"))!;
   const manifest=JSON.parse((await readArtifact(h.store,manifestRef)).toString()) as {logs:Array<{path:string}>;missing:string[]};
   const paths=manifest.logs.map(entry=>entry.path);
   expect(paths).toContain("run/state.json");
   expect(paths.filter(path=>path.startsWith("run/worktrees")||path.startsWith("run/dirs"))).toEqual([]);
   expect(manifest.missing).toEqual([]);expect(archived.missing).toEqual([]);
  }finally{await h.dispose();}
 });
 it("rejects immutable ID conflict, forged hashes and traversal, with private archive files",async()=>{
  const h=await openTestStore();try{
   const ref=await writeArtifact(h.store,"sample",Buffer.from("first"));
   expect(await writeArtifact(h.store,"sample",Buffer.from("first"))).toEqual(ref);
   await expect(writeArtifact(h.store,"sample",Buffer.from("different"))).rejects.toThrow("artifact-id-conflict");
   await expect(readArtifact(h.store,{...ref,hash:"0".repeat(64)})).rejects.toThrow("artifact-hash-mismatch");
   for(const id of ["../escape","/absolute"]) await expect(writeArtifact(h.store,id,Buffer.from("x"))).rejects.toThrow();
   expect((await stat(join(h.store.stateDir,"artifacts","sample","data"))).mode&0o777).toBe(0o600);
   await writeFile(join(h.store.stateDir,"artifacts","sample","data"),"corrupt");
   await expect(readArtifact(h.store,ref)).rejects.toThrow("artifact-hash-mismatch");
  }finally{await h.dispose();}
 });
 it("refuses archive parent symlinks rather than writing outside state",async()=>{
  const h=await openTestStore();try{
   await symlink(h.root,join(h.store.stateDir,"artifacts"));
   await expect(writeArtifact(h.store,"escape",Buffer.from("x"))).rejects.toThrow("control-path-symlink");
  }finally{await h.dispose();}
 });
 it("retains source on a publication failure and never calls a missing stop proof complete",async()=>{
  const h=await archiveCase();try{
   const result=await archiveRun(h.store,{runId:h.claim.runId,sourceDir:h.sourceDir,repoDir:h.repoDir,stopProof:null});
   expect(result.missing).toContain("stop-unconfirmed");
   await expect(verifySnapshot(h.store,result.snapshot!)).rejects.toThrow("snapshot-partial");
   await expect(archiveRun(h.store,{runId:h.claim.runId,sourceDir:h.sourceDir,repoDir:h.repoDir,stopProof:h.stopProof},{beforePublish:()=>{throw Object.assign(new Error("ENOSPC"),{code:"ENOSPC"});}})).rejects.toThrow("ENOSPC");
   expect(await readFile(join(h.sourceDir,"stdout.log"),"utf8")).toBe("raw stdout.log\n");
  }finally{await h.dispose();}
 });
 // Tester D6: captureSnapshot wrote a full `git bundle --all` plus one file per index blob into <stateDir>/staging and
 // never removed them once archived, so every archived run left ~the whole repository behind (~375 MB observed).
 it("leaves no snapshot bundle or blob in staging after an archive, nor after a failure at any publication",async()=>{
  const h=await archiveCase();try{
   const staging=join(h.store.stateDir,"staging");let publications=0;
   await archiveRun(h.store,{runId:h.claim.runId,sourceDir:h.sourceDir,repoDir:h.repoDir,stopProof:h.stopProof},{beforePublish:()=>{publications++;}});
   expect(await readdir(staging)).toEqual([]);
   expect(publications).toBeGreaterThan(2);
   for(let failAt=1;failAt<=publications;failAt++){
    let seen=0;
    await expect(archiveRun(h.store,{runId:h.claim.runId,sourceDir:h.sourceDir,repoDir:h.repoDir,stopProof:h.stopProof},{beforePublish:()=>{if(++seen===failAt)throw new Error("injected-"+failAt);}})).rejects.toThrow("injected-"+failAt);
    expect({failAt,staging:await readdir(staging)}).toEqual({failAt,staging:[]});
   }
  }finally{await h.dispose();}
 });
 it("syncs file contents before publishing a readable immutable reference",async()=>{
  const h=await openTestStore();try{
   const steps:string[]=[];
   const ref=await writeArtifact(h.store,"ordered",Buffer.from("durable"),{syncFile:async file=>{await file.sync();steps.push("synced");},beforePublish:()=>{expect(steps).toEqual(["synced"]);steps.push("published");}});
   expect((await readArtifact(h.store,ref)).toString()).toBe("durable");expect(steps).toEqual(["synced","published"]);
  }finally{await h.dispose();}
 });
 it("hashes a duplicate outside admission and publishes nothing after drain",async()=>{
  const h=await openTestStore(),reading=latch(),resume=latch();try{
   await writeArtifact(h.store,"duplicate",Buffer.from("same"));
   h.store.db.prepare("DELETE FROM artifacts WHERE id=?").run("duplicate");
   const gate=createAdmissionGate();
   const writing=writeArtifact(h.store,"duplicate",Buffer.from("same"),{
    admit:async operation=>{const release=gate.enter();try{return await operation();}finally{release();}},
    beforeDuplicateRead:async()=>{reading.release();await resume.promise;},
   });
   expect(await Promise.race([reading.promise.then(()=>"reading"),writing.then(()=>"published")])).toBe("reading");
   await gate.beginDrain().beforeWriterTransaction;resume.release();
   await expect(writing).rejects.toThrow("panel-draining");
   expect(h.store.db.prepare("SELECT id FROM artifacts WHERE id=?").get("duplicate")).toBeUndefined();
   expect(await readdir(join(h.store.stateDir,"staging"))).toEqual([]);
  }finally{resume.release();await h.dispose();}
 });

 // Tester #230 (plan 2026-11-10 follow-up B, T1): seven checks raised one bare `artifact-id-conflict`, so a blocked run's
 // reason could not say which artifact or which check. Each check now names both, as `<artifactId>:<check>`.
 it("names the artifact id and the check that raised each artifact-id-conflict",async()=>{
  const h=await openTestStore();try{
   const artifacts=join(h.store.stateDir,"artifacts"),data=(id:string)=>join(artifacts,id,"data");
   const bytes=Buffer.from("same"),seen:Record<string,unknown>={};
   const refused=async(id:string,deps:Parameters<typeof writeArtifact>[3]={})=>{
    try{await writeArtifact(h.store,id,bytes,deps);seen[id]="written";}
    catch(error){const e=error as {code?:unknown;detail?:unknown};seen[id]={code:e.code,detail:e.detail};}
   };
   // hash-file: the published data file holds other bytes.
   await writeArtifact(h.store,"c-file",Buffer.from("first"));await refused("c-file");
   // hash-row: the database row names another hash than the bytes being registered.
   h.store.db.prepare("INSERT INTO artifacts VALUES (?,?,?)").run("c-row","0".repeat(64),JSON.stringify({path:"artifacts/c-row/data"}));
   await refused("c-row");
   // data-missing: the id's directory exists without its data file.
   await mkdir(join(artifacts,"c-missing"),{recursive:true,mode:0o700});await refused("c-missing");
   // read-changed: the data file changed while the duplicate was being hashed.
   await writeArtifact(h.store,"c-read",bytes);
   await refused("c-read",{beforeDuplicateRead:()=>utimes(data("c-read"),new Date(0),new Date(0))});
   // parent-changed: the id's directory changed between the hash and the registration.
   await writeArtifact(h.store,"c-parent",bytes);
   await refused("c-parent",{admit:async operation=>{await writeFile(join(artifacts,"c-parent","extra"),"x");return operation();}});
   // identity-changed: the data file changed between the hash and the registration.
   await writeArtifact(h.store,"c-identity",bytes);
   await refused("c-identity",{admit:async operation=>{await utimes(data("c-identity"),new Date(0),new Date(0));return operation();}});
   // nlink: the data file has a second hard link.
   await writeArtifact(h.store,"c-link",bytes);await link(data("c-link"),join(h.root,"c-link-second"));await refused("c-link");
   const conflict=(id:string,check:string)=>({code:"artifact-id-conflict",detail:`${id}:${check}`});
   expect(seen).toEqual({
    "c-file":conflict("c-file","hash-file"),"c-row":conflict("c-row","hash-row"),"c-missing":conflict("c-missing","data-missing"),
    "c-read":conflict("c-read","read-changed"),"c-parent":conflict("c-parent","parent-changed"),
    "c-identity":conflict("c-identity","identity-changed"),"c-link":conflict("c-link","nlink"),
   });
  }finally{await h.dispose();}
 });

 it("rejects a duplicate through a symlinked artifact id directory without registering it",async()=>{
  const h=await openTestStore();try{
   const bytes=Buffer.from("same"),outside=join(h.root,"outside-artifact"),artifacts=join(h.store.stateDir,"artifacts");
   await mkdir(outside,{mode:0o700});await writeFile(join(outside,"data"),bytes,{mode:0o600});await mkdir(artifacts,{mode:0o700});
   await symlink(outside,join(artifacts,"linked"));
   await expect(writeArtifact(h.store,"linked",bytes)).rejects.toThrow("control-path-symlink");
   expect(h.store.db.prepare("SELECT id FROM artifacts WHERE id=?").get("linked")).toBeUndefined();
  }finally{await h.dispose();}
 });

 it("rejects an artifact id directory swapped to a symlink after hashing without registering it",async()=>{
  const h=await openTestStore();try{
   const bytes=Buffer.from("same"),artifacts=join(h.store.stateDir,"artifacts"),idDir=join(artifacts,"swapped"),relocated=join(h.root,"relocated-artifact");
   await mkdir(idDir,{recursive:true,mode:0o700});await writeFile(join(idDir,"data"),bytes,{mode:0o600});
   await expect(writeArtifact(h.store,"swapped",bytes,{admit:async operation=>{
    await rename(idDir,relocated);await symlink(relocated,idDir);return operation();
   }})).rejects.toThrow("control-path-symlink");
   expect(h.store.db.prepare("SELECT id FROM artifacts WHERE id=?").get("swapped")).toBeUndefined();
  }finally{await h.dispose();}
 });
 // Tester #657: a run's report stores its candidate's evidence as ccloop's `evidence-<hash>`; the archive then walks
 // <sourceDir>/control/evidence, which holds the same bytes, and stored them again as `sha256-<hash>`. The archive reuses
 // the evidence row. Mutation M657.1: reuseEvidence returns null -> a sha256-<hash> row and directory appear, red.
 // Mutation M657.4: captureTree keeps its provisional sha256-<hash> ref -> the manifest names an id with no row, red.
 it("an archived file already stored as evidence-<hash> is not stored a second time",async()=>{
  const h=await archiveCase();try{
   const bytes=Buffer.from("{\"evidence\":657}\n"),hash=createHash("sha256").update(bytes).digest("hex");
   const evidence=await writeArtifact(h.store,"evidence-"+hash,bytes);
   await mkdir(join(h.sourceDir,"control","evidence"),{recursive:true,mode:0o700});
   await writeFile(join(h.sourceDir,"control","evidence",`evidence-${hash}.bin`),bytes,{mode:0o600});
   const archived=await archiveRun(h.store,{runId:h.claim.runId,sourceDir:h.sourceDir,repoDir:h.repoDir,stopProof:h.stopProof});
   expect(archived.missing).toEqual([]);
   expect(h.store.db.prepare("SELECT id FROM artifacts WHERE hash=? ORDER BY id").all(hash)).toEqual([{id:evidence.artifactId}]);
   expect((await readdir(join(h.store.stateDir,"artifacts"))).filter(id=>id.endsWith(hash))).toEqual([evidence.artifactId]);
   const manifestRef=archived.artifacts.find(ref=>ref.artifactId.startsWith("archive-"))!;
   const manifest=JSON.parse((await readArtifact(h.store,manifestRef)).toString()) as {logs:Array<{path:string;ref?:{artifactId:string;hash:string}}>};
   const entry=manifest.logs.find(log=>log.path===`control/evidence/evidence-${hash}.bin`)!;
   expect(entry.ref).toEqual(evidence);
   expect((await readArtifact(h.store,entry.ref!)).equals(bytes)).toBe(true);
  }finally{await h.dispose();}
 });
 // Tester #657: archiveFile (snapshot bundles and blobs) reuses the evidence row the same way. Mutation M657.3: drop
 // reuseEvidence from copyAndPublish -> the ref is sha256-<hash> and a second row exists, red.
 it("archiveFile returns the evidence-<hash> row already holding the same bytes",async()=>{
  const h=await archiveCase();try{
   const bytes=Buffer.from("blob 657\n"),hash=createHash("sha256").update(bytes).digest("hex");
   const evidence=await writeArtifact(h.store,"evidence-"+hash,bytes);
   const path=join(h.root,"blob-657");await writeFile(path,bytes,{mode:0o600});
   expect(await archiveFile(h.store,path)).toEqual(evidence);
   expect(h.store.db.prepare("SELECT id FROM artifacts WHERE hash=?").all(hash)).toEqual([{id:evidence.artifactId}]);
  }finally{await h.dispose();}
 });
 // Tester #657: an evidence row whose bytes do not hash to it is not reused; the file is published as sha256-<hash>, as
 // before. Mutation M657.2: reuseEvidence rethrows its ControlError -> archiveRun throws artifact-id-conflict, red.
 it("an evidence row whose bytes cannot be confirmed falls back to sha256-<hash>",async()=>{
  const h=await archiveCase();try{
   const bytes=Buffer.from("{\"evidence\":\"657-fallback\"}\n"),hash=createHash("sha256").update(bytes).digest("hex");
   const evidence=await writeArtifact(h.store,"evidence-"+hash,bytes);
   await writeFile(join(h.store.stateDir,"artifacts",evidence.artifactId,"data"),"corrupted\n");
   await mkdir(join(h.sourceDir,"control","evidence"),{recursive:true,mode:0o700});
   await writeFile(join(h.sourceDir,"control","evidence",`evidence-${hash}.bin`),bytes,{mode:0o600});
   const archived=await archiveRun(h.store,{runId:h.claim.runId,sourceDir:h.sourceDir,repoDir:h.repoDir,stopProof:h.stopProof});
   expect(archived.artifacts).toContainEqual({artifactId:"sha256-"+hash,hash});
   expect((await readArtifact(h.store,{artifactId:"sha256-"+hash,hash})).equals(bytes)).toBe(true);
  }finally{await h.dispose();}
 });

});
