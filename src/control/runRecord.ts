import type { ControlStore } from "./store.js";
import type { Amount, Claim, ExecutionProfileBinding, Grant, RunView } from "./types.js";
import { ControlError } from "./errors.js";

export interface RunRecord extends Claim, RunView {
  remaining:Grant; cumulative:{work:Amount;handoff:Amount}; highWater:number;
  unknown:{work:boolean;handoff:boolean};breaches:number[];
  handoffWorkItemId:string|null;
  predecessorRunId?:string;
  executionProfile?:ExecutionProfileBinding;
  handoffProfile?:ExecutionProfileBinding;
  /** Issue-fixes spec §5.2: ms; set when A1 reserves the first provider attempt / when the run first ends. Absent before schema 9. */
  startedAt?:number;
  endedAt?:number;
}
export function readRun(store:ControlStore,id:string):RunRecord {
  const row=store.db.prepare("SELECT body FROM runs WHERE id=?").get(id);
  if(!row) throw new ControlError("run-not-found");return JSON.parse(String(row.body));
}
