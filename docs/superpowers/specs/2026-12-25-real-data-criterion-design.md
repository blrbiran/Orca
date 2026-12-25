# The finished command is run on the real data once (tester #806)

Orca session `c0a392e9`, 2026-12-25, base `2eaba65cd`. Direction approved by the person on 2026-12-25 (「都按你的建议走」). It
reverses the "#806: not done" line of the handoff.

## 1. What is wrong

In #806 seven tasks built a report over the files another program writes. All 72 tests passed, and the first real line made the
finished command fail: `error` was `null` where the code wanted a boolean, two fields were missing from half the rows, and the
cost had another name. The idea listed the fields but not their types. The same agent wrote the parser and the fixtures from the
same guess, so more or better tests cannot show it. The idea did say where the real data was, and nothing ever read it.

## 2. Design

- **D1. One rule in the clarify instruction.** When the work reads data another program writes, and the idea or an answer says
  where it is, one acceptance criterion runs the finished command on that data. It names the place, only reads, and is met when
  the command succeeds and reports, for each file or source named, at least one record it read *and used*, counted before any
  time window, and how many it could not read. Per file, because one combined count passes while a whole file is skipped; before
  the window, so a quiet period is not a failure. The check prints counts only, and no real record is copied into the
  repository. The text is `REAL_DATA_RULE` in `requirementClarify.ts`.
- **D2. When there is none.** Nobody has said where the data is; the work writes that data itself; or running the command would
  change it. When the data is on another machine, no criterion may need it here.
- **D3. Nothing else changes.** The criterion is an ordinary one: the person sees it before consensus, the split must trace it
  to a task, and that task's check runs it. A red check gives the worker the real error and one more attempt; a second red on
  the same command stops the task (ccloop's `safeToRetry` and repeated-failure rule). No new field, question, state or schema.
  The split instruction is not touched.
- **D4. Versions.** The clarify instruction becomes version 7 and the several-directories text follows it. The flow and feedback
  frames keep their bytes. Rounds already drafted are not drafted again.

## 3. Invariants

- I1. Both requirement frames (one directory, several) carry the rule exactly once.
- I2. Without the rule, its section heading and the head line, version 7 is version 6 byte for byte.

## 4. Evidence

Paid calls, `claude -p --model sonnet`, no tools, Orca's own prompt builders and answer classifier. The original idea is not on
this machine, so P1 is rebuilt from the ledger's description. Read by the author, not blind; 1 to 4 runs a cell. The first text
asked for "at least one record" and was changed after an independent review of this spec; the last column is the shipped text.

| Idea | Version 6 | First text | Shipped text |
|---|---|---|---|
| P1: report over `~/.claude/ccmem` (zh) | 0 of 2 | 4 of 4 | 2 of 2 |
| P2: summary of a gateway log at a named path | 0 of 2 | 2 of 2 | 2 of 2 |
| Bank CSV: place not said in round 1 | – | none in 2 of 2 | none in 2 of 2 |
| Bank CSV: an answer names the place, closing round | – | – | 2 of 2 |
| `truncate` helper | – | none in 2 of 2 | none in 1 of 1 |
| Todo list with its own file | – | none in 2 of 2 | none in 1 of 1 |
| Command that deletes old cache entries | – | none in 2 of 2 | none in 1 of 1 |
| Log on production hosts | – | none in 2 of 2 | none in 2 of 2 |

Splits: none of the 4 drafted from version 6 had a check on the real path. With the first text 4 of 4 had one. With the shipped
text 3 of 4 did; the fourth draft was incomplete (one task, criteria untraced), which Orca hands back as `untraced` whatever
the instruction. Neither split of the production-host idea reads the path here. All calls together: 1.87 USD by the tool's own
figures.

## 5. Acceptance

- A test per invariant, each seen red under the mutation that removes it.
- One paid end-to-end run on a scratch repository whose real data differs from its description: the check runs, reads the place
  outside the repository, and its error reaches the next attempt, or the first attempt already passes on the real data.

Result of that run (sonnet, `acceptEdits`, 0.51 USD, 1 min 44 s from start to landing): the log's description named four
fields, and 14 of its 40 real records had no `ms`. The criterion was written, the split's check ran the command on the log
outside the repository, and the first attempt passed it. The landed command, run by hand on the same log, reports 26 records
read and 14 not read, and its report has no line for the hook those 14 belong to. So the check does what it says and no more:
a format that is wrong for *every* record is caught, one that is wrong for a whole kind of record shows only in the count.
A stricter rule (no unreadable record at all) was not chosen: real logs hold broken lines, and it would stop correct work.
The retry on a red check was not exercised by this run.

## 6. Costs and limits

- The check depends on this machine's data, and it runs wherever a task's checks run: in the run, after the merge, in group
  acceptance and, when enabled, in the check after the target branch takes the work. If the data goes away the check is red
  there too. A stopped task's command can be corrected on the way out (`task accept-attempt --check`); a red on the target
  branch can open a debugging group, which costs money and cannot bring a file back.
- A check's output is kept as evidence and its tail reaches the verifier and the next attempt. "Counts only" keeps records out
  of it, but an error message may still quote one.
- An agent that may not run the check itself (Claude under `acceptEdits` refuses commands with parentheses) sees the data's
  surprises only through that one retry.
- A file of which most lines were skipped still passes (seen above); the count of unreadable records is there for the person
  to see, in the check's evidence and in what the command itself reports.
- It proves that the command reads the data, not that its numbers are right.
- One incident supports it. If it adds unwanted criteria in real use, the rule is one constant to remove.
