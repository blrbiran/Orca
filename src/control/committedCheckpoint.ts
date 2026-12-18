import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ControlError } from "./errors.js";
import { assertRegular } from "./paths.js";
import type { ControlStore } from "./store.js";
import type { Candidate } from "./types.js";

// A leaf module (no control imports beyond errors and paths) so usageSettlement.ts can read a checkpoint without an
// import cycle through checkpoints.ts.
/**
 * Tester #717: a committed checkpoint's identity is its stored bytes -- the file under the run equals the row's body and
 * hashes to the row's hash -- whichever byte form its writer used. Every reader (checkpoints.ts's two, the resume bundle,
 * assertPredecessor, usageSettlement's storedCheckpoint) verifies through this one function; none re-serialises.
 */
export function committedCheckpoint(store:ControlStore,runId:string,checkpointId:string):{candidate:Candidate;bytes:Buffer;hash:string} {
 const row=store.db.prepare("SELECT hash,body FROM checkpoints WHERE id=? AND run_id=?").get(checkpointId,runId);
 if(!row)throw new ControlError("checkpoint-not-committed");
 const path=join(store.stateDir,"checkpoints",runId,checkpointId+".json");assertRegular(path);const bytes=readFileSync(path);
 const hash=String(row.hash);
 if(createHash("sha256").update(bytes).digest("hex")!==hash||!bytes.equals(Buffer.from(String(row.body))))throw new ControlError("checkpoint-hash-mismatch");
 return {candidate:JSON.parse(bytes.toString()) as Candidate,bytes,hash};
}
