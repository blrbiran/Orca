import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { DecisionEvent } from "../ledger/schema.js";
import { appendEvent } from "../ledger/writer.js";
import { git } from "./gitExec.js";
import type { ConflictBlock, MaterialisedConflict } from "./reconcile.js";

/**
 * A' section 3.3 puts the bound line in the commit that implements the
 * decision, and `git blame` on that line is how "which commit implemented it"
 * is answered. A commit-tree commit's tree is fixed the instant it is built,
 * so writing the ledger line afterwards puts it on the following commit — the
 * blame answer is then wrong, and every test still passes. Hence: write the
 * line into the tree, then build.
 */
export async function writeBoundThenCommit(
  copy: string, decisionIds: string[], taskId: string, runId: string, build: () => Promise<string>,
): Promise<string> {
  for (const id of decisionIds) {
    await appendEvent(join(copy, ".decisions"), runId, { ev: "bound", id, taskId, runId });
  }
  await git(copy, ["add", "-A", ".decisions"]);
  // build() reads the index/tree that now contains the bound lines.
  return await build();
}

/**
 * spec §8.1's `reconcile` row, and §5.5's reason for the kind existing at all:
 * choosing to have an agent resolve two agents' colliding code is a choice
 * about code content, not about ordering, and the panel has to be able to tell
 * those apart because the second is an order of magnitude riskier.
 *
 * ⚠️ ONE decision per conflict, not one per block, and the difference is not
 * laziness. §5.5's per-block judgements are the MODEL's — classify this block
 * textual or semantic — and in v1 the reconciliation runs on ccloop's
 * `scripted` adapter, which classifies nothing. Emitting N identical
 * per-block decisions would be C claiming, in an append-only file that can
 * never be corrected, that a classification happened. The choice C actually
 * makes is the one recorded here: reconcile automatically rather than stop at
 * this merge point and escalate (§5.4). The blocks are named inside it so a
 * reader can see what the choice covered. A reconciling agent's own per-block
 * decisions belong in ITS copy's `.decisions/<its-run-id>.jsonl` (§8.0's first
 * row), which is a different file and a different author.
 *
 * ⚠️ This decision lands on W inside the rebuilt merge commit rather than in a
 * separate commit of its own (§8.0's second row), and that is forced rather
 * than chosen. The merge commit's tree comes from the copy; a decision
 * committed onto W between the W tip being captured and the rebuild would not
 * be in that tree, so fast-forwarding W onto the rebuilt commit would DELETE
 * the line again — an append-only violation that nothing would report. §8.0's
 * reason for wanting a separate commit is attribution ("blame should say C,
 * not whoever's task landed next"), and it survives: the rebuilt merge commit
 * is authored by orca and is C's own commit.
 */
export function reconcileDecision(
  roundId: string,
  seq: number,
  taskId: string,
  otherTaskIds: string[],
  // Narrowed to what the text reads, so a caller holding the full
  // MaterialisedConflict stays assignable and one built from a record need not
  // fabricate the rest.
  conflict: Pick<MaterialisedConflict, "conflictedPaths" | "conflictCommit" | "copyPath" | "wTip"> & {
    blocks: Array<Pick<ConflictBlock, "path" | "startLine" | "endLine">>;
  },
  workBranch: string,
  at: string,
): DecisionEvent {
  const where = conflict.blocks.map((b) => `${b.path}:${b.startLine}-${b.endLine}`).join(", ");
  return {
    ev: "decision",
    id: `${roundId}/${seq}`,
    at,
    run: roundId,
    question:
      `landing ${taskId} on ${workBranch} conflicted with ${otherTaskIds.join(", ")} in ` +
      `${conflict.conflictedPaths.join(", ")} (${conflict.blocks.length} block(s): ${where}), even though ` +
      `the two tasks declared write sets that do not intersect`,
    chose:
      `reconcile it automatically: run one ccloop task against the conflict commit ` +
      `${conflict.conflictCommit} in ${conflict.copyPath}, verified by the union of both tasks' required ` +
      `checks, then rebuild the merge commit from the reconciled tree`,
    alternatives: [
      {
        option: `stop at this merge point and escalate to a human (spec §5.4, exit 3)`,
        why_not:
          "both sides contributed a goal, a success condition and required checks, so the reconciliation " +
          "can be given both intents and verified against both tasks' checks; a mis-classified block fails " +
          "that verification rather than passing silently (§5.1), so escalating here would stop the round " +
          "on something a human does not yet have to decide",
      },
    ],
    because:
      "spec §3.4 rule 1: the write-set criterion is an optimisation, so two tasks it judged disjoint can " +
      "still collide at merge time, and §5.0 makes reconciliation the trunk rather than an exception path. " +
      "§5.2 keeps the conflicting task from being the reconciler by construction — the synthesized " +
      "contract carries both sides' intent, which neither task's own contract does",
    undo: {
      how: `git branch -f ${workBranch} ${conflict.wTip}`,
      cost: `discard the reconciled merge commit and re-decide the conflict by hand in ${conflict.copyPath}`,
      blast_radius: `the single merge commit this reconciliation puts on ${workBranch}`,
    },
    scope: "repo",
    kind: "reconcile",
    // Reported-decisions spec 2026-10-20 §6: this row says its grade rather than lean on "absent reads as major", as
    // corrections/derive.ts's closings do (since Orca session 3d229487). Every other code-authored row (the boundary row
    // below, graph.ts's and run.ts's scheduling rows) carries none and relies on absent meaning major.
    importance: "major",
  };
}


/** One side's declared intent, read defensively for an escalation file — a
 * contract that failed to synthesize a reconciliation from is exactly the
 * shape most likely to be missing one of these fields, and the escalation
 * still has to be written when that happens. */
export interface EscalationSide {
  taskId: string;
  goal: string;
  successCondition: string;
}


/** Everything an escalation file (spec §5.4) needs to be written from. */
export interface EscalationFacts {
  /** Names the file: `<runsDir>/escalations/<runId>.md`. */
  runId: string;
  /** Why a human has to look, in the caller's own words — already computed
   * from the refusal/failure this escalation is about. */
  reason: string;
  /** Both sides' intent when both are known; one, or none, when they are not
   * (spec §5.4 asks for "both sides'", but an escalation over an unhandled
   * exception or an unidentifiable other side has no second side to give). */
  sides: EscalationSide[];
  /** The conflicted paths or blocks this escalation is about, when there are
   * any — empty for an escalation that is not about a merge conflict at all
   * (the exception path). */
  conflictBlocks: string[];
  undoHow: string;
  undoCost: string;
  undoBlastRadius: string;
}

/**
 * spec §5.4's path, and nowhere else: NOT on W, because W is a code branch
 * and this is a process file for a human to read, not a decision to bind a
 * commit to.
 */
export function escalationFilePath(runsDir: string, runId: string): string {
  return join(runsDir, "escalations", `${runId}.md`);
}


/**
 * Walks up from ccloop's bin path to find the repository it was built from —
 * the directory holding both its `package.json` and its `.git`. Not hard-coded
 * as "two directories up from dist/cli.js": that is true of ccloop's layout
 * today (package.json's own `bin` field, "dist/cli.js") but is not this
 * module's fact to assume, and ORCA_CCLOOP_BIN (sandbox.ts's escape hatch) is
 * free to point anywhere on disk.
 *
 * *** ERRATUM (2026-09-29, session 2f65a729, plan 2026-09-29-ccloop-git-dependency correction 7) ***
 * "The directory holding both its package.json and its .git" is no longer the test: an
 * installed git dependency has a package.json and no .git, so that walk stopped at the
 * repository that installed ccloop and recorded its HEAD. The directory must also name
 * itself "ccloop" in its package.json. Text above kept verbatim.
 */
async function findCcloopRoot(ccloopBin: string): Promise<string> {
  let dir = dirname(ccloopBin);
  for (let i = 0; i < 8; i += 1) {
    if (existsSync(join(dir, ".git")) && (await packageName(dir)) === "ccloop") return dir;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  throw new Error(`orca: cannot find ccloop's repository root walking up from ${ccloopBin}`);
}

// Only a directory that names itself "ccloop" counts: an installed git
// dependency ("<repo>/node_modules/ccloop") carries no .git, so without the
// name check the walk would stop at the repository that installed it and
// record that repository's HEAD as ccloop's.
async function packageName(dir: string): Promise<unknown> {
  try {
    return (JSON.parse(await readFile(join(dir, "package.json"), "utf8")) as { name?: unknown }).name;
  } catch {
    return undefined;
  }
}

/**
 * spec §9.1's evidence requirement, and the answer to a locked-version
 * dependency ccloop cannot satisfy today: its `package.json` is `private:
 * true` and its `bin` points at a gitignored, unbuilt `dist/`, so it can never
 * be an npm dependency with a lockfile entry. Recording which ccloop this
 * round actually ran on — its HEAD sha and declared version — is what locking
 * a version was FOR: reproducing a round means checking out this exact
 * commit of ccloop, not "whatever was on disk that day".
 *
 * Returned as a single-element array (DecisionEvent's `evidence` field is
 * `string[]`) rather than two, so a reader sees version and sha together
 * rather than having to remember which array index means which.
 *
 * *** ERRATUM (2026-09-29, session 2f65a729, plan 2026-09-29-ccloop-git-dependency correction 7) ***
 * "It can never be an npm dependency" is no longer true: ccloop now ships as a git
 * dependency (`prepare` builds dist/, `files` ships it). An installed copy has no .git,
 * so this function cannot read a HEAD from it and throws by name instead; the sha of an
 * installed copy lives in Orca's lockfile, which this function does not read. Text above kept verbatim.
 */
export async function ccloopEvidence(ccloopBin: string): Promise<string[]> {
  const root = await findCcloopRoot(ccloopBin);
  const pkg = JSON.parse(await readFile(join(root, "package.json"), "utf8")) as { version?: unknown };
  const version = typeof pkg.version === "string" ? pkg.version : "unknown";
  const head = (await git(root, ["rev-parse", "HEAD"])).trim();
  return [`ccloop ${version} @ ${head}`];
}
