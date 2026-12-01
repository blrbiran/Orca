import type { RequirementBlock } from "./requirementRecords.js";
import type { RoundBody, MultiSplitOutput, SplitOutput } from "./requirementSchemas.js";

/** DR20: prose headings in the requirement's content language; ids, paths and dates are not translated. */
const WORDS = {
  en: { statement: "Statement", criteria: "Acceptance criteria", glossary: "Glossary", decisions: "Decisions (ADRs)", rounds: "Rounds", round: "Round",
    consensus: "Consensus", split: "Split", recommended: "- recommended: ", answer: "- answer: ", recommendedMark: " (recommended)", unanswered: "(not answered)", noQuestions: "(no questions)",
    none: "(none)", roundLine: "- round: ", atLine: "- at: ", openBranches: "- open branches:", openQuestions: "- open questions:", criterion: "Criterion", tasks: "Tasks",
    acceptedConflicts: "Accepted conflicts", acceptedDraft: "- accepted draft: ", acceptedBy: "- accepted by: ", provisional: " (provisional: the accepted split reported a conflict with this criterion)",
    context: "- context: ", decision: "- decision: ", consequences: "- consequences: ",
    closingRound: "Closing round", closingFailed: (n: number, m: number) => `Closing round ${n} failed — the acceptance criteria above predate the answers of round ${m}`,
    deliveryOrder: "Delivery order", noOrder: "(no stated order: the split may order the work freely)", after: " — after ", inParallel: "- in parallel: " },
  zh: { statement: "陈述", criteria: "验收标准", glossary: "术语", decisions: "决策（ADR）", rounds: "问答轮次", round: "轮次", consensus: "共识", split: "拆分",
    recommended: "- 推荐：", answer: "- 回答：", recommendedMark: "（推荐）", unanswered: "（未回答）", noQuestions: "（本轮无问题）", none: "（无）", roundLine: "- 轮次：", atLine: "- 时间：",
    openBranches: "- 暂缓的分支：", openQuestions: "- 未回答的问题：", criterion: "标准", tasks: "任务",
    acceptedConflicts: "已接受的冲突", acceptedDraft: "- 接受的草稿：", acceptedBy: "- 接受人：", provisional: "（暂定：已接受的拆分报告了与这条标准的冲突）",
    context: "- 背景：", decision: "- 决定：", consequences: "- 后果：",
    closingRound: "收尾轮次", closingFailed: (n: number, m: number) => `收尾轮次 ${n} 失败——上面的验收标准写于第 ${m} 轮的回答之前`,
    deliveryOrder: "交付顺序", noOrder: "（未声明交付顺序：拆分可以自由安排工作的先后）", after: " — 在 ", afterEnd: " 之后", inParallel: "- 并行：" },
} as const;

export interface RequirementDocumentInput {
  groupId: string;
  requirement: Pick<RequirementBlock, "requirementId" | "repoId" | "slug" | "contentLanguage" | "createdOn" | "consensus"> & Pick<Partial<RequirementBlock>, "acceptedConflicts">;
  rounds: readonly RoundBody[];
  acceptedSplit: SplitOutput | MultiSplitOutput | null;
}

/** Spec §9.2: `.orca/requirements/<createdOn>-<slug>.md`; the n-th candidate (n >= 2) gets `-<n>`. */
export function documentPathOf(createdOn: string, slug: string, suffix: number): string {
  return `.orca/requirements/${createdOn}-${slug}${suffix === 1 ? "" : `-${suffix}`}.md`;
}

/**
 * Final review triage (T7 minors): the text is frozen into the person's repository, so model and person text stays
 * inside the markdown construct it is written in. A list item's later lines are indented under its marker (blank lines
 * stay empty); a heading or a table cell is one line, and a table cell's `|` is escaped.
 */
const lines = (text: string): string[] => text.split(/\r\n|\r|\n/);
const item = (marker: string, text: string): string => lines(text).map((line, i) => (i === 0 ? `${marker}${line}` : line === "" ? "" : `${" ".repeat(marker.length - marker.trimStart().length + 2)}${line}`)).join("\n");
const oneLine = (text: string): string => lines(text).join(" ");
const cell = (text: string): string => oneLine(text).replace(/\|/g, "\\|");

/** N1 spec §10 and §4.3: the one renderer; the panel shows its output and the export writes its output. */
export function renderRequirementDocument(input: RequirementDocumentInput): string {
  const w = WORDS[input.requirement.contentLanguage];
  const valid = input.rounds.filter((round) => round.result !== null);
  const latest = valid.at(-1)?.result ?? null;
  const accepted = (decisions: RoundBody["glossaryDecisions"]) => new Set((decisions ?? []).filter((d) => d.accept).map((d) => d.id));
  const glossary = valid.flatMap((round) => round.result!.glossary.filter((entry) => accepted(round.glossaryDecisions).has(entry.id)));
  const adrs = valid.flatMap((round) => round.result!.adrs.filter((adr) => accepted(round.adrDecisions).has(adr.id)));
  const out: string[] = [
    "---", `orcaRequirementId: ${input.requirement.requirementId}`, `orcaGroupId: ${input.groupId}`, `repo: ${input.requirement.repoId}`, `createdOn: ${input.requirement.createdOn}`, "---",
    `# ${input.requirement.slug ?? `requirement-${input.requirement.requirementId.slice(0, 8)}`}`, "",
  ];
  const section = (title: string, body: string[]) => { out.push(`## ${title}`, "", ...(body.length === 0 ? [w.none] : body), ""); };
  // #557: a criterion the accepted draft reported as not met is marked provisional; a conflict naming a quoted sentence
  // instead of a criterion id is listed, never guessed onto an id.
  const acceptedConflicts = input.requirement.acceptedConflicts;
  const provisional = new Set((acceptedConflicts?.entries ?? []).map((entry) => entry.criterion));
  section(w.statement, latest === null ? [] : [latest.statement]);
  section(w.criteria, (latest?.acceptanceCriteria ?? []).map((c) => item("- ", `${c.id}: ${c.text}${provisional.has(c.id) ? w.provisional : ""}`)));
  // Tester #548 §6: the latest round's stated order; null says none was stated; a round without the key (before clarify
  // v5, or multi-directory) renders no section, so its document keeps its bytes.
  const order = latest?.deliveryOrder;
  if (order === null) out.push(`## ${w.deliveryOrder}`, "", w.noOrder, "");
  else if (order !== undefined) {
    section(w.deliveryOrder, [
      ...order.units.map((unit) => item("- ", `${unit.id}: ${oneLine(unit.name)}${unit.after.length === 0 ? "" : `${w.after}${unit.after.join(", ")}${"afterEnd" in w ? w.afterEnd : ""}`}`)),
      ...order.independent.map((group) => `${w.inParallel}${group.join(", ")}`),
    ]);
  }
  section(w.glossary, glossary.map((entry) => item("- ", `**${oneLine(entry.term)}**: ${entry.definition}`)));
  section(w.decisions, adrs.flatMap((adr) => [`### ${adr.id} ${oneLine(adr.title)}`, "", item(w.context, adr.context), item(w.decision, adr.decision), item(w.consequences, adr.consequences), ""]).slice(0, -1));
  out.push(`## ${w.rounds}`, "");
  if (valid.length === 0) out.push(w.none, "");
  // Human ruling (tester feedback round 2026-10-28): rounds are numbered by their position on the chain the caller passes
  // (chainRounds), as the panel does and as the ids of rounds drafted since are; the stored roundNo is not shown.
  const positionOf = (roundNo: number): number => { const i = input.rounds.findIndex((round) => round.roundNo === roundNo); return i === -1 ? roundNo : i + 1; };
  for (const round of input.rounds) {
    if (round.result === null) {
      // Tester #542 (design 2026-12-01, review of revision 2, item 3): a failed closing round has no result, so the criteria
      // above are the last round's, written before its answers; a consensus taken then keeps saying so in the frozen text.
      const before = valid.filter((r) => input.rounds.indexOf(r) < input.rounds.indexOf(round)).at(-1);
      if (round.closing === true && round.state === "failed" && before !== undefined) out.push(`### ${w.closingFailed(positionOf(round.roundNo), positionOf(before.roundNo))}`, "");
      continue;
    }
    const answers = new Map((round.answers ?? []).map((answer) => [answer.id, answer]));
    // Tester #542: a closing round asked nothing (`noQuestions` below); its heading says what it was for.
    out.push(`### ${round.closing === true ? w.closingRound : w.round} ${positionOf(round.roundNo)}`, "");
    if (round.result!.questions.length === 0) out.push(w.noQuestions);
    for (const q of round.result!.questions) {
      const answer = answers.get(q.id);
      out.push(item("- ", `${q.id}: ${q.question}`));
      // Issue 95: an answer picked as the recommendation (its kind, never a string comparison) is one marked line.
      if (answer?.kind === "recommended") out.push(item(`  ${w.answer}`, `${answer.text}${w.recommendedMark}`));
      else out.push(item(`  ${w.recommended}`, q.recommendedAnswer), item(`  ${w.answer}`, answer?.text ?? w.unanswered));
    }
    out.push("");
  }
  const consensus = input.requirement.consensus;
  section(w.consensus, consensus === null ? [] : [
    `${w.roundLine}${positionOf(consensus.roundNo)}`, `${w.atLine}${consensus.at}`,
    ...(consensus.openBranches.length === 0 ? [] : [w.openBranches, ...consensus.openBranches.map((branch) => item("  - ", branch))]),
    ...(consensus.openQuestions.length === 0 ? [] : [w.openQuestions, ...consensus.openQuestions.map((question) => `  - ${question}`)]),
  ]);
  if (acceptedConflicts !== undefined) {
    // #557: the frozen record of what the person accepted knowing it contradicts the requirement as written.
    out.push(`## ${w.acceptedConflicts}`, "", `${w.acceptedDraft}${acceptedConflicts.draftNo}`, `${w.acceptedBy}${acceptedConflicts.acceptedBy}`, `${w.atLine}${acceptedConflicts.acceptedAt}`);
    for (const entry of acceptedConflicts.entries) {
      out.push(item("- ", `${entry.criterion}: ${entry.why}${entry.feedback === undefined ? "" : ` (feedback: "${entry.feedback}")`}`));
    }
    out.push("");
  }
  if (input.acceptedSplit !== null) {
    const rows = (latest?.acceptanceCriteria ?? []).map((c) => {
      const tasks = input.acceptedSplit!.tasks.filter((task) => task.traces.includes(c.id)).map((task) => task.taskId);
      return `| ${cell(c.id)} | ${tasks.length === 0 ? "—" : tasks.map(cell).join(", ")} |`;
    });
    out.push(`## ${w.split}`, "", `| ${w.criterion} | ${w.tasks} |`, "| --- | --- |", ...rows, "");
  }
  return out.join("\n");
}
