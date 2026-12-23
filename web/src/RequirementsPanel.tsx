/**
 * N1 spec §11.2: the Requirements section. Every state and number on it is the server's (the requirement view);
 * the browser originates only intents. Model-written text is shown as written (human ruling H8); the panel's own words
 * go through t.
 */
import type { GroupCardVerb } from "./controlApi.js";
import { RequirementMarkdown } from "./RequirementMarkdown.js";
import { actionRow, documentSectionTitle, roundBox, roundSummary } from "./ui/requirementClasses.js";
import { overviewRegionId } from "./overviewNavigation.js";
import { goalSummary } from "./CardGoal.js";
import type { OverviewTarget } from "./overviewNavigation.js";
import { useContext, useEffect, useState, type JSX } from "react";
import { groupFilter } from "./ui/classes.js";
import { AccountContext, mayHumanOnly } from "./AuthGate.js";
import { formatRoute } from "./sections.js";
import { useTranslation } from "react-i18next";
import { GroupActionsMenu } from "./GroupActionsMenu.js";
import { ChargeRetry } from "./ChargeRetry.js";
import i18n, { LANGUAGE_NAMES, PANEL_LANGUAGES, enumText } from "./i18n.js";
import { explainBesideCode, explainEstimatorCheck, explainEstimatorRejection } from "./ccloopCodes.js";
import { explainRefusal, explainRunReason } from "./refusalExplain.js";
import type { PanelLanguage } from "./i18n.js";
import { TokenInput, shortTokens } from "./TokenInput.js";
import { Select } from "./ui/Select.js";
import { Menu, MenuItem } from "./ui/Menu.js";
import { localDateTime } from "./ui/localTime.js";
import type { ControlAction } from "./controlApi.js";
import { nextCommandId } from "./controlApi.js";
import type { ControlRefusal, KeptForDelivery } from "./controlState.js";
import type { AgentsViewV1, ControlConfigV1, ControlSummaryV1, IdeaShapeFinding, ModelListState, OperatorPreferencesV1, RequirementConflictV1, RequirementDraftEditPayloadV1, RequirementViewV1, TerminalCountV1 } from "./controlTypes.js";
import { terminalCountIn } from "./groupCategory.js";
import { blocksAcceptance } from "../../src/shared/ideaShapeBlocking.js";
import { requirementSelection } from "./requirementAgent.js";
import { inScope } from "./projectScope.js";
import type { GroupScope } from "./projectScope.js";
import { EMPTY_DRAFTS, EMPTY_NEW_REQUIREMENT_FORM, NEW_REQUIREMENT_FORM, answerKey, feedbackKey, limitKey, setDraft } from "./detailDrafts.js";
import type { AnswerChoice, AnswerDraft, DetailDrafts, DraftSlot, EditableDrafts, NewRequirementDraft, NewRequirementForm, ReviseDraft } from "./detailDrafts.js";

type View = RequirementViewV1;
type Round = View["rounds"][number];
type Draft = View["drafts"][number];
/** Every reason code this section can show, each with its one-line explanation (requirements.reason.*). */
const REASONS = [
  "clarify-output-invalid", "clarify-call-failed", "split-output-invalid", "split-call-failed", "split-validation-exhausted", "requirement-budget-exhausted", "requirement-usage-unknown",
  "requirement-agent-quota", "requirement-export-conflict", "requirement-export-path-blocked", "requirement-export-pending", "requirement-not-split",
] as const;
type Reason = (typeof REASONS)[number];
/** The reasons recovery-retry lifts: a failed round or draft re-queues, a blocked export re-arms (spec §11.1, §15 item 11). */
// Tester follow-up E §7 (#125): a step whose last call failed is retried like one whose output was invalid.
// Dogfood finding (1): so is one whose call ended on an exhausted quota, once the agent is switched or the quota reset.
const RETRYABLE: readonly string[] = ["clarify-output-invalid", "clarify-call-failed", "split-output-invalid", "split-call-failed", "split-validation-exhausted", "requirement-agent-quota", "requirement-export-conflict", "requirement-export-path-blocked"];
const BUDGET_EXHAUSTED = "requirement-budget-exhausted";
const EXPORT_PENDING = "requirement-export-pending";
const isReason = (code: string): code is Reason => (REASONS as readonly string[]).includes(code);

function revisionOf(view: View): number { return view.summary.commandRevision; }

/** What a requirement command may clear once it succeeded: the submitted draft, by its slot and key (spec §11 R2). */
export interface Submitted { slot: DraftSlot; key: string; value: unknown }
type OnCommand = (action: ControlAction, submitted?: Submitted) => void;
/**
 * Issue #220: each installation's model list as last read, and a read of one not yet asked for; and the operator's agent
 * preferences (null: not read yet), which decide what "your default" and an empty model box resolve to.
 */
type ModelLists = { models?: (installationId: string) => ModelListState | undefined; onModels?: (installationId: string) => void;
  preferences?: OperatorPreferencesV1 | null };

/**
 * Issue #220: the agent select and, once one is chosen, its model -- from the agent's catalog when it was read, the
 * placeholder the model an empty box resolves to. Shared by the New requirement form and the set-agent control (#236), so
 * both choose alike. `defaultOption` offers "your default" (no agent); without it the select starts empty until one is
 * chosen. What "your default" and an empty box resolve to is the server's rule (web/src/requirementAgent.ts); without the
 * preferences it falls back to the installation's default, as before.
 */
function selectionOf(agents: AgentsViewV1 | null, agent: string, lists: ModelLists, defaultOption: boolean) {
  const prefs = lists.preferences ?? null;
  // #246: "your default" with no agent named anywhere is the one installed agent, as requirement-open picks it.
  const installed = defaultOption ? agents?.installations.map((row) => row.id) : undefined;
  const resolved = prefs === null ? (agent === "" ? null : { agent, model: null }) : requirementSelection(prefs, agent === "" ? undefined : agent, installed);
  // The installation the call will run on: the picked one, or "your default" resolved.
  const runs = resolved === null ? undefined : agents?.installations.find((row) => row.id === resolved.agent);
  const runsModel = runs === undefined ? null : resolved?.model ?? runs.defaults.model;
  const listed = runs === undefined ? undefined : lists.models?.(runs.id);
  return { prefs, resolved, runs, runsModel, listed };
}

/**
 * Issue #220: the model requirement-open and requirement-set-agent would refuse as `agent-selection-invalid` -- the server's
 * test is `selectorMissOf` (src/control/estimatorCompatibility.ts): a codex catalog that was read (cache or probe) and lists
 * models, but not this one. Null when the server would not refuse it on that ground, including a catalog not read yet.
 */
export function refusedModel(agents: AgentsViewV1 | null, agent: string, model: string, lists: ModelLists, defaultOption = false): string | null {
  const { runsModel, listed } = selectionOf(agents, agent, lists, defaultOption);
  const sent = model.trim() === "" ? runsModel : model.trim();
  if (sent === null || listed?.state !== "ready") return null;
  const view = listed.view;
  if (view.kind !== "codex" || view.source === "none" || view.models.length === 0) return null;
  return view.models.some((row) => row.model === sent) ? null : sent;
}

function AgentModelFields(props: { agents: AgentsViewV1 | null; agent: string; model: string; name: string; defaultOption?: boolean;
  onAgent: (agent: string) => void; onModel: (model: string) => void } & ModelLists): JSX.Element {
  const { t } = useTranslation();
  const { agent } = props, model = props.model.trim();
  const { prefs, resolved, runs, runsModel, listed } = selectionOf(props.agents, agent, props, props.defaultOption === true);
  const onDefault = agent === "" && props.defaultOption === true;
  // "Your default" reads its agent's catalog as a pick does, so its warning can show without a pick.
  useEffect(() => { if (onDefault && runs !== undefined && props.models?.(runs.id) === undefined) props.onModels?.(runs.id); }, [onDefault, runs?.id]);
  const listId = `${props.name}-list`;
  const unlisted = (shown: string): boolean => listed?.state === "ready" && listed.view.models.length > 0 && !listed.view.models.some((row) => row.model === shown);
  return (
    <>
      <label>{t("requirements.agent")}<Select value={agent} placeholder={t("requirements.chooseAgent")}
        onValueChange={(value) => { props.onAgent(value); if (value !== "" && props.models?.(value) === undefined) props.onModels?.(value); }}
        options={[...(props.defaultOption === true ? [{ value: "", label: t("requirements.agentDefault") }] : []),
          ...(props.agents?.installations ?? []).map((installation) => ({ value: installation.id, label: installation.id }))]} /></label>
      {onDefault && prefs !== null && (resolved === null
        ? <small role="note">{t("requirements.noDefaultAgent")}</small>
        : runsModel !== null && <small>{t("requirements.defaultResolved", { agent: resolved.agent, model: runsModel })}</small>)}
      {onDefault && runsModel !== null && unlisted(runsModel) && <small role="note">{t("requirements.defaultUnlisted", { model: runsModel })}</small>}
      {/* Issue #220: a model the provider's catalog does not list used to surface only after submit, with the fix in another
          page; the model is chosen here, from the agent's catalog when it was read, and the placeholder is what an empty box
          resolves to. */}
      {agent !== "" && runs !== undefined && runsModel !== null && (
        <label>{t("requirements.model")}
          <input name={props.name} value={props.model} placeholder={runsModel} list={listed?.state === "ready" ? listId : undefined}
            onChange={(event) => props.onModel(event.currentTarget.value)} />
          {listed?.state === "ready" && (
            <datalist id={listId}>
              {listed.view.models.map((row) => <option key={row.model} value={row.model} />)}
            </datalist>
          )}
          {listed?.state === "loading" && <small>{t("agents.models.loading")}</small>}
          {listed?.state === "ready" && model !== "" && !listed.view.models.some((row) => row.model === model) && <small role="note">{t("requirements.modelUnlisted")}</small>}
          {model === "" && unlisted(runsModel) && <small role="note">{t("requirements.defaultUnlisted", { model: runsModel })}</small>}
        </label>
      )}
    </>
  );
}

/**
 * Issue #236 (plan follow-up B, T10): the reasons a requirement call is blocked on its agent -- the catalog no longer lists
 * the frozen selector (A2), or ccloop refused it at accept as single-call-unsupported. The server's test is
 * `blockedOnRequirementAgent` (src/control/estimatorCompatibility.ts); the view carries the reason only.
 */
const AGENT_BLOCK = /^agent-selection-invalid:|^accept-refused:[^:]*:single-call-unsupported(?=$|:|\s)/;

/** Issue #236: retrying the same frozen agent blocks again, so the block offers another agent (requirement-set-agent). */
function SetAgent(props: { view: View; agents: AgentsViewV1 | null; onCommand: OnCommand } & ModelLists): JSX.Element {
  const { t } = useTranslation();
  const [agent, setAgent] = useState(""), [model, setModel] = useState("");
  const chosenModel = model.trim();
  const refused = agent === "" ? null : refusedModel(props.agents, agent, model, props);
  const refusedId = `set-agent-refused-${props.view.summary.groupId}`;
  return (
    <form aria-label={t("requirements.setAgent.title")} onSubmit={(event) => {
      event.preventDefault();
      if (agent === "" || refused !== null) return;
      props.onCommand({ verb: "requirement-set-agent", groupId: props.view.summary.groupId, expectedRevision: revisionOf(props.view),
        payload: { agent: { agent, ...(chosenModel === "" ? {} : { model: chosenModel }) } } });
    }}>
      <h5>{t("requirements.setAgent.title")}</h5>
      <p>{t("requirements.setAgent.why")}</p>
      <AgentModelFields agents={props.agents} agent={agent} model={model} name={`set-agent-model-${props.view.summary.groupId}`}
        onAgent={(value) => { setAgent(value); setModel(""); }} onModel={setModel} preferences={props.preferences ?? null}
        {...(props.models === undefined ? {} : { models: props.models })} {...(props.onModels === undefined ? {} : { onModels: props.onModels })} />
      {refused !== null && <p role="note" data-tone="warn" id={refusedId}>{t("requirements.modelRefused", { model: refused })}</p>}
      <button type="submit" disabled={agent === "" || refused !== null} aria-describedby={refused === null ? undefined : refusedId}>{t("requirements.setAgent.submit")}</button>
    </form>
  );
}

function NewRequirement(props: { config: ControlConfigV1; agents: AgentsViewV1 | null; language: PanelLanguage; onCommand: OnCommand;
  repoId?: string | null; onRepo?: (repoId: string) => void;
  scope?: GroupScope; targets?: readonly string[]; repoLabel?: (repoId: string) => string } & ModelLists & EditableDrafts): JSX.Element | null {
  const { t } = useTranslation();
  // Accounts spec §3.5: requirement-open.limit is human-only. A member opens with the server's default limit instead.
  const mayLimit = mayHumanOnly(useContext(AccountContext));
  const scope = props.scope;
  const all = scope?.kind === "all";
  const chosenRepoId = scope?.kind === "project" ? scope.repoId : props.repoId;
  // Ruling R1 (#219): the form's own choices live in the draft store, so they outlive leaving the section. App forgets the
  // target when the scope changes (App.tsx, the scope-change effect).
  const form = props.drafts.newRequirementForm[NEW_REQUIREMENT_FORM] ?? EMPTY_NEW_REQUIREMENT_FORM;
  const setForm = (change: Partial<NewRequirementForm>): void => props.onDraft("newRequirementForm", NEW_REQUIREMENT_FORM, { ...form, ...change });
  const localRepoId = form.localRepoId ?? props.config.repositories[0]?.repoId ?? "";
  // Spec §6: in All projects the target is this form's own, empty until chosen, and choosing it does not leave All.
  const target = form.target;
  // Spec §6 and §8 (Task 4 review M1): only a held target -- a registered project's control repository -- counts as
  // chosen; one that dropped out of the project list is unchosen again, whatever this form still remembers.
  const choices = all ? props.config.repositories.filter((repo) => (props.targets ?? []).includes(repo.repoId)) : props.config.repositories;
  const held = choices.some((repo) => repo.repoId === target);
  // Fix round 1 (ruling M1): a target seen unheld is forgotten, so a later re-listing needs a new choice.
  useEffect(() => { if (all && target !== "" && !held) setForm({ target: "" }); }, [all, target, held]);
  // Project switcher spec D4: the chosen project's repository when the control plane holds it, else this form's own.
  const repoId = all ? (held ? target : "")
    : chosenRepoId != null && props.config.repositories.some((repo) => repo.repoId === chosenRepoId) ? chosenRepoId : localRepoId;
  // Spec §11 R2: the content belongs to its concrete target. Text typed in All before a target is chosen belongs to
  // no project; the next explicit choice takes it when that target has no draft of its own, and drops it either way
  // (ruling M2), so it never resurfaces under a later target or over another target's draft.
  const defaults: NewRequirementDraft = { idea: "", tokens: null, language: props.language, agent: "" };
  const unowned = form.unowned;
  // Text in the limit field that is not an amount: the held number is stale, so the form must not send it.
  const [limitBad, setLimitBad] = useState(false);
  const draft = repoId === "" ? unowned ?? defaults : props.drafts.newRequirement[repoId] ?? defaults;
  const edit = (change: Partial<NewRequirementDraft>): void => {
    if (repoId === "") setForm({ unowned: { ...draft, ...change } });
    else props.onDraft("newRequirement", repoId, { ...draft, ...change });
  };
  const setRepoId = (next: string): void => {
    if (all) {
      if (unowned !== null && props.drafts.newRequirement[next] === undefined) props.onDraft("newRequirement", next, unowned);
      setForm({ target: next, unowned: null });
      return;
    }
    setForm({ localRepoId: next }); props.onRepo?.(next);
  };
  if (props.config.repositories.length === 0) return <p role="note">{t("requirements.noRepository")}</p>;
  // Plan decision P1: no target is safe without a project list; the list's own note above says why.
  if (scope?.kind === "unresolved") return null;
  if (scope?.kind === "project" && scope.repoId === null) return <p role="note">{t("requirements.notUnderControl")}</p>;
  // A held-by-the-project repository the control plane's config lacks is no target either: never fall back to the first.
  if (scope?.kind === "project" && scope.repoId !== null && !props.config.repositories.some((repo) => repo.repoId === scope.repoId)) {
    return <p role="note">{t("requirements.repositoryNotConfigured")}</p>;
  }
  const { idea, tokens, language, agent } = draft;
  const model = (draft.model ?? "").trim();
  // Issue #220: a model the server would refuse (agent-selection-invalid) blocks the submit here, with the reason beside it.
  const refused = refusedModel(props.agents, agent, model, props, true);
  return (
    <form aria-label={t("requirements.newTitle")} onSubmit={(event) => {
      event.preventDefault();
      if (repoId === "" || limitBad || refused !== null) return;
      const groupId = `requirement-${nextCommandId()}`;
      // Issue #220: the model is sent only with the agent it was chosen for; empty keeps that agent's default.
      props.onCommand({ verb: "requirement-open", groupId, expectedRevision: 0, payload: {
        groupId, repoId, idea, contentLanguage: language, ...(mayLimit ? { limit: { tokens, activeMs: 14_400_000, attempts: 40, sessions: 40 } } : {}),
        ...(agent === "" ? {} : { agent: { agent, ...(model === "" ? {} : { model }) } }) } },
      { slot: "newRequirement", key: repoId, value: draft });
    }}>
      <h3>{t("requirements.newTitle")}</h3>
      <label>{t("requirements.repository")}<Select value={repoId} onValueChange={setRepoId} placeholder={t("project.chooseTarget")}
        options={[...(all ? [{ value: "", label: t("project.chooseTarget"), disabled: true }] : []),
          ...choices.map((repo) => ({ value: repo.repoId, label: all ? props.repoLabel?.(repo.repoId) ?? repo.displayName : repo.displayName }))]} /></label>
      <label>{t("requirements.idea")}<textarea value={idea} onChange={(e) => edit({ idea: e.currentTarget.value })} required /></label>
      {/* Tester follow-up F §3 (#81, human 「要收起来」): the limit and the content language are rarely changed, so they fold
          into a closed Options block; the agent line below stays on the first screen (#220). The summary names the values in
          force, so a folded choice is never a hidden one. */}
      <details data-requirement-options=""><summary>{t("requirements.options")} <span className="text-xs text-muted">{LANGUAGE_NAMES[language]}{mayLimit && tokens !== null ? ` · ${shortTokens(tokens)}` : ""}</span></summary>
        {mayLimit && <TokenInput label={t("requirements.limit")} aria-label={t("requirements.limit")} min={0} value={tokens} allowEmpty emptyLabel={t("budget.unlimited")} onClear={()=>{setLimitBad(false);edit({tokens:null});}} onChange={(n) => { setLimitBad(false); edit({ tokens: n }); }} onInvalid={() => setLimitBad(true)} onReset={() => setLimitBad(false)} />}
        <label>{t("requirements.contentLanguage")}<Select value={language} onValueChange={(value) => edit({ language: value as PanelLanguage })}
          options={PANEL_LANGUAGES.map((lang) => ({ value: lang, label: LANGUAGE_NAMES[lang] }))} /></label>
      </details>
      {/* Tester follow-up F §3: with no agent installed the call cannot run; say so before submit and point at the fix. */}
      {props.agents !== null && props.agents.installations.length === 0 && (
        <p role="note" data-tone="warn" data-testid="requirement-no-agent">{t("requirements.noAgentInstalled")} <a href="#settings/agents">{t("nav.settings")} › {t("settings.category.agents")}</a></p>
      )}
      <AgentModelFields agents={props.agents} agent={agent} model={draft.model ?? ""} name="new-requirement-model" defaultOption
        onAgent={(value) => edit({ agent: value, model: "" })} onModel={(value) => edit({ model: value })} preferences={props.preferences ?? null}
        {...(props.models === undefined ? {} : { models: props.models })} {...(props.onModels === undefined ? {} : { onModels: props.onModels })} />
      {/* #81: the capability note folds away; the agent line above already says what the call will use. */}
      <details><summary>{t("requirements.capabilityHint")}</summary><p role="note">{t("requirements.capabilityNote")}</p></details>
      {refused !== null && <p role="note" data-tone="warn" id="new-requirement-refused" data-testid="requirement-model-refused">{t("requirements.modelRefused", { model: refused })}</p>}
      <button type="submit" className="btn-primary" disabled={idea.trim() === "" || repoId === "" || limitBad || refused !== null}
        aria-describedby={refused === null ? undefined : "new-requirement-refused"}>{t("requirements.open")}</button>
    </form>
  );
}

/** Spec §11 R2: a requirement's owner identity, the first part of every key its drafts are stored under. */
const ownerOf = (view: View) => ({ repoId: view.summary.repoId, groupId: view.summary.groupId, requirementId: view.requirement.requirementId });

function RoundForm(props: { view: View; round: Round; onCommand: OnCommand } & EditableDrafts): JSX.Element {
  const { t } = useTranslation();
  const result = props.round.result!;
  const owner = ownerOf(props.view);
  const key = answerKey(owner.repoId, owner.groupId, owner.requirementId, props.round.roundNo);
  const stored = props.drafts.answer[key];
  // Spec §11 R2: only this round's current ids are shown or sent; an id the draft lacks is today's default.
  const choiceOf = (id: string): AnswerChoice => stored?.choice[id] ?? { kind: "recommended" };
  const decisionOf = (id: string): boolean => stored?.decisions[id] ?? true;
  const current: AnswerDraft = stored ?? { choice: {}, decisions: {} };
  const setChoice = (id: string, value: AnswerChoice): void => props.onDraft("answer", key, { ...current, choice: { ...current.choice, [id]: value } });
  const setDecision = (id: string, accept: boolean): void => props.onDraft("answer", key, { ...current, decisions: { ...current.decisions, [id]: accept } });
  // Tester follow-up E §7 (#251): `finish` answers and closes clarification in one command (no next round is drafted).
  const send = (all: boolean, finish = false) => props.onCommand({ verb: "requirement-answer", groupId: props.view.summary.groupId, expectedRevision: revisionOf(props.view), payload: {
    ...(finish ? { finish: true as const } : {}),
    roundNo: props.round.roundNo,
    answers: result.questions.map((q) => { const c = all ? { kind: "recommended" as const } : choiceOf(q.id); return c.kind === "text" ? { id: q.id, kind: "text", text: c.text } : { id: q.id, kind: "recommended" }; }),
    glossaryDecisions: result.glossary.map((entry) => ({ id: entry.id, accept: decisionOf(entry.id) })),
    adrDecisions: result.adrs.map((adr) => ({ id: adr.id, accept: decisionOf(adr.id) })),
  } }, stored === undefined ? undefined : { slot: "answer", key, value: stored });
  const unfilled = result.questions.some((q) => { const c = choiceOf(q.id); return c.kind === "text" && c.text.trim() === ""; });
  const decision = (id: string, label: string) => (
    <fieldset key={id} aria-label={`${id} ${label}`}>
      <legend>{id} {label}</legend>
      <label><input type="radio" name={`d-${id}`} checked={decisionOf(id)} onChange={() => setDecision(id, true)} />{t("requirements.accept")}</label>
      <label><input type="radio" name={`d-${id}`} checked={!decisionOf(id)} onChange={() => setDecision(id, false)} />{t("requirements.reject")}</label>
    </fieldset>
  );
  return (
    <form onSubmit={(event) => { event.preventDefault(); send(false); }}>
      {result.questions.length === 0 && <p>{t("requirements.noQuestions")}</p>}
      {result.questions.map((q) => {
        const c = choiceOf(q.id);
        return (
          <fieldset key={q.id} aria-label={`${q.id} ${q.question}`}>
            <legend>{q.id} {q.question}</legend>
            <p>{t("requirements.recommended", { answer: q.recommendedAnswer })}</p>
            <p>{t("requirements.why", { why: q.why })}</p>
            <label><input type="radio" name={`q-${q.id}`} checked={c.kind === "recommended"} onChange={() => setChoice(q.id, { kind: "recommended" })} />{t("requirements.useRecommended")}</label>
            <label><input type="radio" name={`q-${q.id}`} checked={c.kind === "text"} onChange={() => setChoice(q.id, { kind: "text", text: "" })} />{t("requirements.ownAnswer")}</label>
            {c.kind === "text" && <textarea value={c.text} onChange={(e) => setChoice(q.id, { kind: "text", text: e.currentTarget.value })} />}
          </fieldset>
        );
      })}
      {[...result.glossary.map((entry) => decision(entry.id, entry.term)), ...result.adrs.map((adr) => decision(adr.id, adr.title))]}
      <div className={actionRow}>
        <button type="button" onClick={() => send(true)}>{t("requirements.acceptAll")}</button>
        <button type="submit" disabled={unfilled}>{t("requirements.sendAnswers")}</button>
        <button type="button" disabled={unfilled} onClick={() => send(false, true)}>{t("requirements.answerAndFinish")}</button>
      </div>
    </form>
  );
}

function Consensus(props: { view: View; round: Round; onCommand: OnCommand } & EditableDrafts): JSX.Element {
  const { t } = useTranslation();
  const [asking, setAsking] = useState(false);
  const branches = props.view.rounds.filter((r) => r.result !== null).at(-1)?.result?.openBranches ?? [];
  // Issue 88: consensus on a round still awaiting answers closes it unanswered (requirementCommands.ts
  // applyRequirementConsensus records them as the consensus's openQuestions). The split prompt is the document, which
  // lists them as not answered beside their recommended answers; nothing makes the split take those answers.
  const unanswered = props.round.state === "awaiting-answers" ? props.round.result?.questions.length ?? 0 : 0;
  const unansweredTitle = t("requirements.consensusUnansweredTitle", { count: unanswered, round: props.round.roundNo });
  // Tester #354: consensus writes no glossary or ADR decision, so a round with no questions would drop them from the
  // document. Such a round is finished by answering it instead -- with the round form's decisions (accept unless the
  // person chose Reject there), and its answer draft handed back as submitted, as the form's own send does.
  const result = props.round.state === "awaiting-answers" ? props.round.result : null;
  const finishes = result != null && result.questions.length === 0 && result.glossary.length + result.adrs.length > 0;
  const owner = ownerOf(props.view);
  const key = answerKey(owner.repoId, owner.groupId, owner.requirementId, props.round.roundNo);
  const stored = props.drafts.answer[key];
  const decisionOf = (id: string): boolean => stored?.decisions[id] ?? true;
  const send = () => finishes ? props.onCommand({ verb: "requirement-answer", groupId: props.view.summary.groupId, expectedRevision: revisionOf(props.view), payload: {
    finish: true, roundNo: props.round.roundNo, answers: [],
    glossaryDecisions: result.glossary.map((entry) => ({ id: entry.id, accept: decisionOf(entry.id) })), adrDecisions: result.adrs.map((adr) => ({ id: adr.id, accept: decisionOf(adr.id) })),
  } }, stored === undefined ? undefined : { slot: "answer", key, value: stored })
    : props.onCommand({ verb: "requirement-consensus", groupId: props.view.summary.groupId, expectedRevision: revisionOf(props.view), payload: { roundNo: props.round.roundNo } });
  return (
    <>
      <button type="button" onClick={() => (branches.length > 0 || unanswered > 0 ? setAsking(true) : send())}>{t("requirements.consensus")}</button>
      {asking && (
        <div role="dialog" aria-label={unanswered > 0 ? unansweredTitle : t("requirements.consensusTitle")}>
          {unanswered > 0 && <><p>{unansweredTitle}</p><p>{t("requirements.consensusUnanswered")}</p></>}
          {branches.length > 0 && <><p>{t("requirements.consensusTitle")}</p>
          <ul>{branches.map((branch) => <li key={branch}>{branch}</li>)}</ul></>}
          <div className={actionRow}>
            <button type="button" onClick={() => { setAsking(false); send(); }}>{t("requirements.consensusConfirm")}</button>
            <button type="button" onClick={() => setAsking(false)}>{t("requirements.consensusCancel")}</button>
          </div>
        </div>
      )}
    </>
  );
}

function canAddImpliedPath(view: View, draft: Draft, entry: { taskId: string; path: string; writers: string[] }): boolean {
  const dirs = view.summary.multiDir?.dirs;
  if (dirs === undefined) return true;
  const task = draft.output?.tasks.find((candidate) => candidate.taskId === entry.taskId);
  const writer = draft.output?.tasks.find((candidate) => candidate.taskId === entry.writers[0]);
  if (task === undefined || writer === undefined || !("writes" in task) || !("writes" in writer)) return false;
  const dir = writer.writes.find((write) => write.targetPaths.some((path) => path.replace(/\/+$/, "") === entry.path || path === entry.path))?.dir ?? writer.writes[0]?.dir;
  if (dir === undefined) return false;
  if (task.writes.some((write) => write.dir === dir)) return true;
  const position = (key: string): number => dirs.findIndex((member) => member.key === key);
  const primary = Math.min(...task.writes.map((write) => position(write.dir)));
  const added = position(dir);
  return primary >= 0 && added >= primary;
}

const conflictsOf = (draft: Draft): RequirementConflictV1[] => (draft.output !== null && "requirementConflicts" in draft.output ? draft.output.requirementConflicts ?? [] : []);

/** Only the current (latest) draft's conflicts are announced; a superseded draft's are a note (same tone). */
function RequirementConflicts(props: { conflicts: RequirementConflictV1[]; current: boolean }): JSX.Element {
  const { t } = useTranslation();
  return (
    <div role={props.current ? "alert" : "note"} data-tone="warn" data-requirement-conflicts>
      <p>{t("requirements.requirementConflictsTitle", { count: props.conflicts.length })}</p>
      <ul>{props.conflicts.map((entry, index) => <li key={index}>{t("requirements.requirementConflict", { criterion: entry.criterion, why: entry.why })}
        {entry.feedback !== undefined && <><br /><small>{t("requirements.requirementConflictFeedback", { feedback: entry.feedback })}</small></>}</li>)}</ul>
    </div>
  );
}

function IdeaShapeFindings({ entries, blocking = false }: { entries: IdeaShapeFinding[]; blocking?: boolean }): JSX.Element {
  const { t } = useTranslation();
  return <div role={blocking ? "alert" : "note"} aria-label={t("requirements.ideaShapesTitle")} data-tone="warn">
    <p>{t("requirements.ideaShapesTitle")}</p>
    <ul>{entries.map((entry) => <li key={entry.key}>
      {/* #640 disposition: an explicit export the agreement only omits is described as an omission, not a new shape. */}
      {t(`requirements.ideaShapes.${entry.kind === "unstated"
        ? entry.found.length > 0 ? "possible-change" : entry.affirmedExport === true ? "exported-omission" : entry.kind
        : entry.kind}`, { key: entry.key, expected: entry.expected.join(" / "), count: entry.skipped ?? 0 })}
      {entry.found.map(({ location, signature }, index) => <div key={index}>{location} · <code>{signature}</code></div>)}
    </li>)}</ul>
  </div>;
}

function DraftReview(props: { view: View; draft: Draft; current: boolean; onCommand: OnCommand; archived?: boolean } & EditableDrafts): JSX.Element {
  const { t } = useTranslation();
  const { draft } = props, groupId = props.view.summary.groupId;
  const owner = ownerOf(props.view);
  const key = feedbackKey(owner.repoId, owner.groupId, owner.requirementId, draft.draftNo);
  const feedback = props.drafts.feedback[key] ?? "";
  // Scheduled flows and groups spec 2026-10-24 §13.3: the person may keep this split in the plan library.
  const maySave = mayHumanOnly(useContext(AccountContext)) && props.archived !== true && draft.draftHash !== null
    && (draft.state === "awaiting-review" || props.view.requirement.acceptedDraftNo === draft.draftNo);
  const [moreOpen, setMoreOpen] = useState(false);
  // #351 addendum (spec D2, the Issue 88 shape): a draft whose split reports conflicts is accepted only after a dialog.
  const [confirmingHash, setConfirmingHash] = useState<string | null>(null);
  const conflicts = conflictsOf(draft);
  const ideaShapes = props.current && draft.state === "awaiting-review" ? props.view.requirement.ideaShapes ?? [] : [];
  const blockingShapes = ideaShapes.filter(blocksAcceptance);
  const accepted = props.view.requirement.acceptedIdeaShapes;
  const accept = (despiteIdeaChanges?: true) => props.onCommand({ verb: "requirement-draft-accept", groupId,
    expectedRevision: revisionOf(props.view), payload: { draftNo: draft.draftNo, draftHash: draft.draftHash!, ...(despiteIdeaChanges ? { despiteIdeaChanges } : {}) } });
  const mayEdit = !props.archived && draft.state === "awaiting-review" && draft.draftHash !== null;
  const edit = (change: RequirementDraftEditPayloadV1["edit"]) =>
    props.onCommand({ verb: "requirement-draft-edit", groupId, expectedRevision: revisionOf(props.view), payload: { draftNo: draft.draftNo, draftHash: draft.draftHash!, edit: change } });
  return (
    <section aria-label={t("requirements.draft", { n: draft.draftNo })}>
      <details open={props.current}>
        <summary><h4 className="inline">{t("requirements.draft", { n: draft.draftNo })} · {enumText("draftState", draft.state)}{draft.output === null ? "" : ` · ${t("requirements.draftTasks", { count: draft.output.tasks.length })}`}</h4></summary>
      {draft.output !== null && (
        // Tester #31: four columns to review the split by (task, title, depends on, checks); the rest of a task folds
        // under its title, so eight columns no longer crowd out the ones that decide the review.
        <table className="split-draft"><thead><tr>{(["id", "title", "dependsOn", "checks"] as const).map((c) => <th key={c}>{t(`requirements.columns.${c}`)}</th>)}</tr></thead>
          <tbody>{draft.output.tasks.map((task) => {
            // Multi-directory projects spec §6.2: a multi task's paths and checks are per directory.
            const writes = "writes" in task ? task.writes : [{ dir: "", targetPaths: task.targetPaths, checks: task.checks }];
            const targetPaths = writes.flatMap((write) => write.targetPaths.map((path) => (write.dir === "" ? path : `${write.dir}:${path}`)));
            const more = ([["targetPaths", targetPaths.join(", ")], ["labels", task.labels.join(", ")], ["loopPlan", task.loopPlan ?? ""], ["traces", task.traces.join(", ")]] as const)
              .filter(([, value]) => value !== "");
            return (
            <tr key={task.taskId}><td>{task.taskId}</td>
              <td>{task.title}
                {more.length > 0 && <details data-task-more={task.taskId}><summary>{t("requirements.taskMore")}</summary>
                  <dl className="mx-0 mb-0 mt-1">{more.map(([column, value]) => <div key={column} className="flex gap-[6px]"><dt className="text-muted">{t(`requirements.columns.${column}`)}</dt><dd className="m-0 wrap-anywhere">{value}</dd></div>)}</dl></details>}</td>
              <td>{task.dependsOn.join(", ")}</td><td>{writes.flatMap((write) => write.checks).join(" ; ")}</td></tr>);
          })}</tbody></table>
      )}
      {draft.layers?.map((layer, index) => <p key={index}>{t("requirements.layer", { n: index + 1, tasks: layer.join(", ") })}</p>)}
      {draft.implicitEdges?.map((edge) => <p key={`${edge.from}>${edge.to}`}>{t("requirements.implicitEdge", { from: edge.from, to: edge.to, paths: [...new Set(edge.conflicts.map((c) => `${c.a} ∩ ${c.b}`))].join(", ") })}</p>)}
      {(draft.parallelCandidates ?? []).length > 0 && <p role="note" data-parallel-candidates>{t("requirements.parallelCandidates", { pairs: draft.parallelCandidates!.map((pair) => `${pair.before} ∥ ${pair.after}`).join(", ") })}
        {/* Tester follow-up K: the person applies the hint; the server re-validates the edited split as the next draft. */}
        {mayEdit && <button type="button" className="ms-2" data-apply-parallel onClick={() => edit({ kind: "apply-parallel-candidates", all: true })}>{t("requirements.applyParallel")}</button>}</p>}
      {/* Tester #335: a broad claim (src/**) shared by tasks no dependency orders makes them take turns; narrowing frees them. */}
      {(draft.overlapSerialized ?? []).map((entry) => <p role="note" data-overlap-serialized key={`${entry.a}|${entry.b}`}>{t("requirements.overlapSerialized", { a: entry.a, b: entry.b, paths: entry.paths.join(", ") })}</p>)}
      {(draft.impliedPathsOutsideTargets ?? []).map((entry) => <p role="note" data-implied-path key={`${entry.taskId}:${entry.path}`}>{t("requirements.impliedPath", { task: entry.taskId, path: entry.path, writers: entry.writers.join(", ") })}
        {mayEdit && canAddImpliedPath(props.view, draft, entry) && <button type="button" className="ms-2" data-add-implied-path onClick={() => edit({ kind: "add-implied-path", taskId: entry.taskId, path: entry.path })}>{t("requirements.addImpliedPath", { task: entry.taskId, path: entry.path })}</button>}</p>)}
      {/* Tester #345: a path a task's goal names that no task may write (the split adds only files the base commit lacks). */}
      {(draft.goalPathsOutsideTargets ?? []).map((entry) => <p role="note" data-goal-path key={`${entry.taskId}:${entry.path}`}>{t("requirements.goalPath", { task: entry.taskId, path: entry.path })}</p>)}
      {/* Tester #362: a data file the requirement names, listed as a target path (the program's runtime data is no deliverable). */}
      {(draft.runtimeDataPaths ?? []).map((entry) => {
        // Multi split instruction version 6: a multi draft's entry names its directory key, shown `<dir>:<path>`.
        const path = entry.dir === undefined ? entry.path : `${entry.dir}:${entry.path}`;
        return <p role="note" data-runtime-data-path key={`${entry.taskId}:${path}`}>{t("requirements.runtimeDataPath", { task: entry.taskId, path })}</p>;
      })}
      {/* Dogfood finding (3): Orca re-drafted after the person's feedback; nothing in this draft reports on the feedback. */}
      {draft.feedbackAfterRedraft !== undefined && <p role="note" data-tone="warn" data-feedback-after-redraft>
        {t("requirements.feedbackAfterRedraft", { n: draft.draftNo, first: draft.feedbackAfterRedraft.redrafts[0], on: draft.feedbackAfterRedraft.feedbackDraftNo, feedback: draft.feedbackAfterRedraft.feedback })}
        {draft.feedbackAfterRedraft.conflictsBefore.length > 0 && <> {t("requirements.feedbackConflictsBefore", { criteria: draft.feedbackAfterRedraft.conflictsBefore.join(", ") })}</>}</p>}
      {/* #351 addendum: the split's own report that this draft does not meet the requirement as written (code does not judge it). */}
      {conflicts.length > 0 && <RequirementConflicts conflicts={conflicts} current={props.current} />}
      {ideaShapes.length > 0 && <IdeaShapeFindings entries={ideaShapes} blocking={blockingShapes.length > 0} />}
      {accepted?.draftNo === draft.draftNo && <><p>{t("requirements.ideaShapesAccepted", { by: accepted.acceptedBy })}</p><IdeaShapeFindings entries={accepted.entries} /></>}
      {draft.reasons.length > 0 && <><p>{t("requirements.handedBack")}</p><ul>{draft.reasons.map((reason) => { const words = explainSplitReason(reason); return <li key={reason}>{reason}{words !== null ? ` · ${words}` : ""}</li>; })}</ul></>}
      {!props.archived && draft.state === "awaiting-review" && (
        <>
          <label>{t("requirements.feedback")}<textarea value={feedback} onChange={(e) => props.onDraft("feedback", key, e.currentTarget.value)} /></label>
          <div className={actionRow}>
          <button type="button" disabled={feedback.trim() === ""} onClick={() => props.onCommand({ verb: "requirement-draft-feedback", groupId, expectedRevision: revisionOf(props.view), payload: { draftNo: draft.draftNo, feedback } },
            { slot: "feedback", key, value: feedback })}>{t("requirements.sendBack")}</button>
          <button type="button" onClick={() => (conflicts.length > 0 || blockingShapes.length > 0 ? setConfirmingHash(draft.draftHash) : accept())}>{t("requirements.acceptSplit")}</button>
          </div>
          {confirmingHash !== null && confirmingHash === draft.draftHash && (
            <div role="dialog" aria-label={conflicts.length > 0 ? t("requirements.requirementConflictsTitle", { count: conflicts.length }) : t("requirements.ideaShapesTitle")}>
              {conflicts.length > 0 && <><p>{t("requirements.requirementConflictsTitle", { count: conflicts.length })}</p>
              <ul>{conflicts.map((entry, index) => <li key={index}>{t("requirements.requirementConflict", { criterion: entry.criterion, why: entry.why })}</li>)}</ul>
              <p>{t("requirements.requirementConflictsHelp")}</p></>}
              {blockingShapes.length > 0 && <><IdeaShapeFindings entries={blockingShapes} /><p>{t("requirements.ideaShapesConfirm")}</p></>}
              <div className={actionRow}>
                <button type="button" onClick={() => { setConfirmingHash(null); accept(blockingShapes.length > 0 ? true : undefined); }}>{t("requirements.acceptAnyway")}</button>
                <button type="button" onClick={() => setConfirmingHash(null)}>{t("requirements.consensusCancel")}</button>
              </div>
            </div>
          )}
        </>
      )}
      {maySave && (
        // Tester follow-up F §3 (#81, human 「要收起来」): saving a split to the library is rare beside reviewing it, so it
        // waits in the draft's "⋯" menu.
        <div className={actionRow}><Menu open={moreOpen} onOpenChange={setMoreOpen}
          trigger={<button type="button" className="ms-0" aria-label={t("requirements.draftMore")}>⋯</button>}>
          <MenuItem onSelect={() => props.onCommand({ verb: "plan-library-save", groupId, expectedRevision: 0, payload: {
            source: { kind: "requirement-draft", groupId, draftNo: draft.draftNo, draftHash: draft.draftHash! },
            name: (props.view.requirement.slug ?? props.view.requirement.idea).slice(0, 200),
          } })}>{t("requirements.saveSplit")}</MenuItem>
        </Menu></div>
      )}
      </details>
    </section>
  );
}

/** Spec §11.1: set-limit on a clarifying group edits its reduced ledger; the waiting call goes on once it fits. */
function RaiseLimit(props: { view: View; onCommand: OnCommand } & EditableDrafts): JSX.Element {
  const { t } = useTranslation();
  // Accounts spec §3.5: set-limit is human-only; a member is told who can raise it instead of a control that 403s.
  const mayLimit = mayHumanOnly(useContext(AccountContext));
  // Spec §11 R2: a typed limit is the group's, kept across detail closure; the ledger's limit until one is typed.
  const key = limitKey(props.view.summary.repoId, props.view.summary.groupId);
  const stored = props.drafts.limit[key];
  const tokens = stored===undefined?props.view.ledger.limit.tokens:stored;
  const [limitBad, setLimitBad] = useState(false);
  if (!mayLimit) return <p role="note">{t("requirements.ownerRaisesLimit")}</p>;
  return (
    <form aria-label={t("requirements.raiseLimit")} onSubmit={(event) => {
      event.preventDefault();
      if (limitBad) return;
      props.onCommand({ verb: "set-limit", groupId: props.view.summary.groupId, expectedRevision: revisionOf(props.view), payload: { limit: { ...props.view.ledger.limit, tokens } } },
        stored === undefined ? undefined : { slot: "limit", key, value: stored });
    }}>
      <TokenInput label={t("requirements.limit")} aria-label={t("requirements.limit")} min={0} value={tokens} allowEmpty emptyLabel={t("budget.unlimited")} onClear={()=>{setLimitBad(false);props.onDraft("limit",key,null);}} onChange={(n) => { setLimitBad(false); props.onDraft("limit", key, n); }} onInvalid={() => setLimitBad(true)} onReset={() => setLimitBad(false)} />
      <button type="submit" disabled={limitBad}>{t("requirements.raiseLimit")}</button>
    </form>
  );
}

/**
 * QA walk (session e236bbe4): the text above the first section -- front matter between `---` fences, then `# <slug>`.
 * The front matter is its own small preformatted block, its lines as written; the rest is the same markdown subset as a
 * section's body, so the title is a heading rather than a literal "#".
 */
function DocumentLead(props: { text: string }): JSX.Element {
  const front = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(props.text.replace(/\r\n?/g, "\n"));
  const rest = front === null ? props.text : props.text.replace(/\r\n?/g, "\n").slice(front[0].length).trim();
  return (
    <>
      {front !== null && <pre className="requirement-front-matter m-0 mb-2 text-xs whitespace-pre-wrap wrap-anywhere text-muted">{front[1]}</pre>}
      {rest !== "" && <RequirementMarkdown text={rest} />}
    </>
  );
}

/**
 * Issue #77: the document read as sections at its `## ` headings (src/control/requirementDocument.ts writes them), each
 * heading and body as plain text nodes -- no markdown is interpreted and nothing is injected. Text before the first
 * heading stays above the sections; a document without one stays a single preformatted block.
 */
function DocumentText(props: { text: string; contentLanguage: "en" | "zh"; consensusAt: string | null }): JSX.Element {
  const parts = props.text.split(/^## /m);
  if (parts.length === 1) return <pre>{props.text}</pre>;
  const [lead, ...sections] = parts;
  return (
    <>
      {lead!.trim() !== "" && <DocumentLead text={lead!.trim()} />}
      {sections.map((section, index) => {
        const cut = section.indexOf("\n");
        const title = (cut === -1 ? section : section.slice(0, cut)).trim(), body = cut === -1 ? "" : section.slice(cut + 1).trim();
        // The stored/exported document keeps its ISO evidence. Only its generated consensus line is localized in this view.
        const language = props.contentLanguage, prefix = language === "zh" ? "- 时间：" : "- at: ";
        const shown = props.consensusAt !== null && title === (language === "zh" ? "共识" : "Consensus")
          ? body.split("\n").map((line) => line === `${prefix}${props.consensusAt}` ? `${prefix}${localDateTime(props.consensusAt)}` : line).join("\n") : body;
        return (
          <section key={index} aria-label={title} title={title === (language === "zh" ? "共识" : "Consensus") ? props.consensusAt ?? undefined : undefined}>
            <h5 className={documentSectionTitle}>{title}</h5>
            {/* Issue 96: the body's markdown subset is rendered; every other construct stays text. */}
            {shown !== "" && <RequirementMarkdown text={shown} />}
          </section>
        );
      })}
    </>
  );
}

const SCOPES = ["small", "medium", "large"] as const;
const CLARITIES = ["clear", "fair", "vague"] as const;

/**
 * Clarify caps spec 2026-10-21 §3.6: the class code holds clarification to -- the model's judgement with its reasons,
 * the person's own when set -- the caps it gives (the server's numbers), and a way to set it while clarifying.
 */
function ClarifySize(props: { view: View; onCommand: OnCommand; editable: boolean }): JSX.Element | null {
  const { t } = useTranslation();
  const clarify = props.view.clarify;
  const effective = clarify?.override ?? clarify?.classification ?? null;
  const [scope, setScope] = useState<(typeof SCOPES)[number]>(effective?.scope ?? "medium");
  const [clarity, setClarity] = useState<(typeof CLARITIES)[number]>(effective?.clarity ?? "fair");
  // Before round 1 has answered there is nothing judged yet: the model's class is still coming.
  if (clarify === undefined || (clarify.override === null && (props.view.rounds[0]?.result ?? null) === null)) return null;
  const { classification, override } = clarify;
  return (
    <section aria-label={t("requirements.size")}>
      <h4>{t("requirements.size")} · {enumText("requirementScope", clarify.tier)}</h4>
      {/* Tester #37: what the size is for, in one line; setting one's own folds away, the model's judgement is the default. */}
      <p role="note">{t("requirements.sizeExplain")}</p>
      {classification !== null
        ? <p>{t("requirements.modelJudged", { scope: enumText("requirementScope", classification.scope), scopeReason: classification.scopeReason,
          clarity: enumText("requirementClarity", classification.clarity), clarityReason: classification.clarityReason })}</p>
        : override === null && <p>{t("requirements.unclassified")}</p>}
      {override !== null && <p>{t("requirements.personSet", { scope: enumText("requirementScope", override.scope), clarity: enumText("requirementClarity", override.clarity) })}</p>}
      <p>{t("requirements.caps", { rounds: clarify.roundCap, questions: clarify.questions, glossary: clarify.glossary, adrs: clarify.adrs })}</p>
      {props.editable && (
        <details className="requirement-set-size"><summary>{t("requirements.setOwnSize")}</summary>
        <form aria-label={t("requirements.setSize")} onSubmit={(event) => {
          event.preventDefault();
          props.onCommand({ verb: "requirement-classify", groupId: props.view.summary.groupId, expectedRevision: revisionOf(props.view), payload: { scope, clarity } });
        }}>
          <label>{t("requirements.scope")}<Select value={scope} onValueChange={setScope}
            options={SCOPES.map((value) => ({ value, label: enumText("requirementScope", value) }))} /></label>
          <label>{t("requirements.clarity")}<Select value={clarity} onValueChange={setClarity}
            options={CLARITIES.map((value) => ({ value, label: enumText("requirementClarity", value) }))} /></label>
          <button type="submit" disabled={effective !== null && effective.scope === scope && effective.clarity === clarity}>{t("requirements.setSize")}</button>
        </form>
        </details>
      )}
    </section>
  );
}

/** Issue #83: an answered round as one line per question -- a recommended answer once, marked -- with the rest folded away. */
function AnsweredRound(props: { round: Round }): JSX.Element {
  const { t } = useTranslation();
  const result = props.round.result!;
  const questionOf = new Map(result.questions.map((q) => [q.id, q]));
  const decided = (decisions: Round["glossaryDecisions"]) => new Map((decisions ?? []).map((d) => [d.id, d.accept]));
  const glossary = decided(props.round.glossaryDecisions), adrs = decided(props.round.adrDecisions);
  return (
    <>
      <ul>{(props.round.answers ?? []).map((a) => (
        <li key={a.id}><span title={questionOf.get(a.id)?.question}>{a.id}</span>: {a.text}{a.kind === "recommended" ? ` ${t("requirements.recommendedMark")}` : ""}</li>
      ))}</ul>
      <details>
        <summary>{t("requirements.roundDetails")}</summary>
        {result.questions.map((q) => <p key={q.id}>{q.id} {q.question} · {t("requirements.why", { why: q.why })}</p>)}
        {result.glossary.map((e) => <p key={e.id}>{e.id} {e.term}: {e.definition} · {t(glossary.get(e.id) ? "requirements.accept" : "requirements.reject")}</p>)}
        {result.adrs.map((a) => <p key={a.id}>{a.id} {a.title} · {t(adrs.get(a.id) ? "requirements.accept" : "requirements.reject")}</p>)}
      </details>
    </>
  );
}

/**
 * Spec §10.3: the active chain (the server's `clarify.chain`; every round when an older view has none), each round with
 * its 1-based position, and the superseded rounds folded under the earliest later revision on the chain.
 */
function chainOf(view: View): Array<{ round: Round; position: number; superseded: Round[] }> {
  return chainEntries(view.rounds, view.clarify?.chain);
}

/** The same over any host's rounds (gaps spec §9: a flow clarify step's rounds take this UI, not a fork of it). */
export function chainEntries(rounds: Round[], chain: number[] | undefined): Array<{ round: Round; position: number; superseded: Round[] }> {
  const order = chain ?? rounds.map((r) => r.roundNo);
  const byNo = new Map(rounds.map((r) => [r.roundNo, r]));
  const entries = order.flatMap((roundNo, i) => { const r = byNo.get(roundNo); return r === undefined ? [] : [{ round: r, position: i + 1, superseded: [] as Round[] }]; });
  const onChain = new Set(order);
  for (const r of rounds) {
    if (onChain.has(r.roundNo)) continue;
    const holder = entries.find((e) => e.round.revises !== undefined && e.round.roundNo > r.roundNo) ?? entries.at(-1);
    holder?.superseded.push(r);
  }
  return entries;
}

/**
 * Spec §10.3 (Issue #76): edit an answered round's answers and send them as a revision. It is appended as a new round,
 * never overwriting this one; later rounds on the chain become superseded and their answers are carried into the next
 * round as recommendations unless the person keeps them out. The dialog states the cost before anything is sent.
 */
/** What a revision sends (`requirement-revise`'s payload; a flow clarify step's round edit carries the same body). */
export type RoundRevision = {
  roundNo: number; answers: Array<{ id: string; kind: "recommended" } | { id: string; kind: "text"; text: string }>;
  glossaryDecisions: Array<{ id: string; accept: boolean }>; adrDecisions: Array<{ id: string; accept: boolean }>; reason?: string; exclude?: number[];
};

export function ReviseRound(props: { round: Round; position: number; later: Array<{ roundNo: number; position: number }>; onRevise: (revision: RoundRevision) => void;
  /** Ruling R1 (#219): the open revision held by the caller's draft store (null: closed); without it the form keeps its own. */
  draft?: ReviseDraft | null; onDraft?: (draft: ReviseDraft | null) => void }): JSX.Element {
  const { t } = useTranslation();
  const result = props.round.result!;
  const answered = new Map((props.round.answers ?? []).map((a) => [a.id, a]));
  const initial = (): Record<string, AnswerChoice> => Object.fromEntries(result.questions.map((q) => {
    const a = answered.get(q.id);
    return [q.id, a?.kind === "text" ? { kind: "text", text: a.text } : { kind: "recommended" }];
  }));
  const decided = new Map([...(props.round.glossaryDecisions ?? []), ...(props.round.adrDecisions ?? [])].map((d) => [d.id, d.accept]));
  const [asking, setAsking] = useState(false);
  const [own, setOwn] = useState<ReviseDraft | null>(null);
  const form = props.onDraft === undefined ? own : props.draft ?? null;
  const setForm = props.onDraft ?? setOwn;
  const open = form !== null;
  const { choice, decisions, reason, exclude }: ReviseDraft = form ?? { choice: {}, decisions: {}, reason: "", exclude: [] };
  const edit = (change: Partial<ReviseDraft>): void => { if (form !== null) setForm({ ...form, ...change }); };
  const setChoice = (next: Record<string, AnswerChoice>): void => edit({ choice: next });
  const setDecisions = (next: Record<string, boolean>): void => edit({ decisions: next });
  const setReason = (next: string): void => edit({ reason: next });
  const setExclude = (next: number[]): void => edit({ exclude: next });
  const setOpen = (next: boolean): void => setForm(next ? { choice: initial(), decisions: {}, reason: "", exclude: [] } : null);
  const accepts = (id: string): boolean => decisions[id] ?? decided.get(id) ?? true;
  const send = (): void => {
    setAsking(false); setOpen(false);
    props.onRevise({
      roundNo: props.round.roundNo,
      answers: result.questions.map((q) => { const c = choice[q.id] ?? { kind: "recommended" as const }; return c.kind === "text" ? { id: q.id, kind: "text" as const, text: c.text } : { id: q.id, kind: "recommended" as const }; }),
      glossaryDecisions: result.glossary.map((entry) => ({ id: entry.id, accept: accepts(entry.id) })),
      adrDecisions: result.adrs.map((adr) => ({ id: adr.id, accept: accepts(adr.id) })),
      ...(reason.trim() === "" ? {} : { reason: reason.trim() }), ...(exclude.length === 0 ? {} : { exclude }),
    });
  };
  if (!open) return <button type="button" onClick={() => setOpen(true)}>{t("requirements.revise")}</button>;
  const label = t("requirements.reviseTitle", { n: props.position });
  return (
    <form aria-label={label} onSubmit={(event) => { event.preventDefault(); setAsking(true); }}>
      {result.questions.map((q) => {
        const c = choice[q.id] ?? { kind: "recommended" as const };
        return (
          <fieldset key={q.id} aria-label={`${q.id} ${q.question}`}>
            <legend>{q.id} {q.question}</legend>
            <p>{t("requirements.recommended", { answer: q.recommendedAnswer })}</p>
            <label><input type="radio" name={`rv-${props.round.roundNo}-${q.id}`} checked={c.kind === "recommended"} onChange={() => setChoice({ ...choice, [q.id]: { kind: "recommended" } })} />{t("requirements.useRecommended")}</label>
            <label><input type="radio" name={`rv-${props.round.roundNo}-${q.id}`} checked={c.kind === "text"} onChange={() => setChoice({ ...choice, [q.id]: { kind: "text", text: "" } })} />{t("requirements.ownAnswer")}</label>
            {c.kind === "text" && <textarea aria-label={t("requirements.answerOf", { id: q.id })} value={c.text} onChange={(e) => setChoice({ ...choice, [q.id]: { kind: "text", text: e.currentTarget.value } })} />}
          </fieldset>
        );
      })}
      {[...result.glossary.map((e) => [e.id, e.term] as const), ...result.adrs.map((a) => [a.id, a.title] as const)].map(([id, text]) => (
        <fieldset key={id} aria-label={`${id} ${text}`}>
          <legend>{id} {text}</legend>
          <label><input type="radio" name={`rvd-${props.round.roundNo}-${id}`} checked={accepts(id)} onChange={() => setDecisions({ ...decisions, [id]: true })} />{t("requirements.accept")}</label>
          <label><input type="radio" name={`rvd-${props.round.roundNo}-${id}`} checked={!accepts(id)} onChange={() => setDecisions({ ...decisions, [id]: false })} />{t("requirements.reject")}</label>
        </fieldset>
      ))}
      <label>{t("requirements.reviseReason")}<textarea aria-label={t("requirements.reviseReason")} value={reason} onChange={(e) => setReason(e.currentTarget.value)} /></label>
      {props.later.map(({ roundNo, position }) => (
        <label key={roundNo}><input type="checkbox" checked={exclude.includes(roundNo)}
          onChange={(e) => { const on = e.currentTarget.checked; setExclude(on ? [...exclude, roundNo].sort((a, b) => a - b) : exclude.filter((n) => n !== roundNo)); }} />
          {t("requirements.reviseExclude", { n: position })}</label>
      ))}
      <div className={actionRow}>
        <button type="submit" disabled={result.questions.some((q) => { const c = choice[q.id]; return c?.kind === "text" && c.text.trim() === ""; })}>{t("requirements.reviseSend")}</button>
        <button type="button" onClick={() => setOpen(false)}>{t("requirements.reviseCancel")}</button>
      </div>
      {asking && (
        <div role="dialog" aria-label={t("requirements.reviseConfirmTitle", { n: props.position })}>
          <p>{t("requirements.reviseCost")}</p>
          <div className={actionRow}>
            <button type="button" onClick={send}>{t("requirements.reviseConfirm")}</button>
            <button type="button" onClick={() => setAsking(false)}>{t("requirements.reviseKeep")}</button>
          </div>
        </div>
      )}
    </form>
  );
}

/** Issue #87: the time since the drafting step was asked for, ticking once a second while it is shown. */
function Elapsed(props: { since: number }): JSX.Element {
  const { t } = useTranslation();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(timer); }, []);
  const seconds = Math.max(0, Math.floor((now - props.since) / 1000));
  const elapsed = seconds < 60 ? t("requirements.elapsedSeconds", { n: seconds }) : t("requirements.elapsedMinutes", { m: Math.floor(seconds / 60), s: seconds % 60 });
  return <>{t("requirements.draftingFor", { elapsed })}</>;
}

/** Tester #35: the share of a finite token limit from which the requirement's budget line warns. */
const NEAR_LIMIT = 0.8;

type NextStep = { key: "retry" | "settle" | "answer" | "consensus" | "review" | "prepare" | "waiting"; n?: number; region: "problem" | "answers" | "draft" | null };

/**
 * Tester #27, #33, #34: the one next step, said under the heading, from the facts the page already shows further down.
 * Earlier entries win: something failed or stopped, then the person's answers, the split to review, consensus, preparation.
 */
function NextStepLine(props: { groupId: string; step: NextStep }): JSX.Element {
  const { t } = useTranslation();
  const { step } = props;
  const go = (): void => {
    if (step.region === null) return;
    const element = document.getElementById(overviewRegionId("requirement", props.groupId, step.region));
    element?.focus(); element?.scrollIntoView?.({ block: "start" });
  };
  return (
    // Tester #76: a note like the panel's others (role=note: the well, radius and padding), its button on the same line.
    <p role="note" data-testid="requirement-next" data-tone={step.key === "waiting" ? undefined : "warn"} className={actionRow}>
      <span><strong>{t("requirements.next.label")}</strong>{t(`requirements.next.${step.key}` as const, { n: step.n ?? 0 })}{step.region !== null && " "}</span>
      {step.region !== null && <button type="button" onClick={go}>{t("requirements.next.go")}</button>}
    </p>
  );
}

/**
 * Tester #107: a hand-back reason's meaning in the reader's words, beside the code (which stays). One entry per code family
 * the server's explainSplitReason (src/control/requirementSplit.ts) covers; null for a reason that carries its checker's own
 * message (`plan:`, other `import:` items, `graph:`, `schema:`) or a code this panel does not know.
 */
const EXPAND_REFUSALS: readonly string[] = ["investigate-target", "design-target", "path-shape", "unknown-plan", "investigate-max-files", "skills-shape"];
const IMPORT_ITEMS: readonly string[] = ["duplicate-dependency", "dangling-dependency", "duplicate-success-condition"];
export function explainSplitReason(reason: string): string | null {
  const parts = reason.split(":");
  const key = parts[0] === "expand" ? (EXPAND_REFUSALS.includes(parts.at(-1)!) ? `expand.${parts.at(-1)}` : null)
    : parts[0] === "import" ? (IMPORT_ITEMS.includes(parts[1] ?? "") ? `import.${parts[1]}` : null)
    : parts[0] === "checks-primary" ? "checksPrimary" : parts[0] === "ledger-path" ? "ledgerPath" : parts[0] === "check-write-scope" ? "checkWriteScope"
    : ["path", "trace", "untraced", "dir"].includes(parts[0]!) ? parts[0]! : null;
  return key === null ? null : (i18n.t as (key: string) => string)(`requirements.splitReason.${key}`);
}

/** Tester #76: the stages of a requirement's flow, each done, current or ahead -- derived from what the view already holds. */
export type FlowStage = "clarify" | "consensus" | "split" | "accepted" | "exported";
export function flowSteps(view: View): Array<{ stage: FlowStage; state: "done" | "current" | "ahead" }> {
  const consensus = view.requirement.consensus !== null, accepted = view.requirement.acceptedDraftNo !== null;
  const exported = view.requirement.export.state === "done";
  // Clarifying is over once every round is answered (the person can then say "We agree", or ask for one more round, which
  // makes this stage current again) and, of course, once consensus is recorded.
  const clarified = consensus || view.rounds.at(-1)?.state === "answered";
  const stages: Array<[FlowStage, boolean]> = [["clarify", clarified], ["consensus", consensus], ["split", accepted], ["accepted", accepted], ["exported", exported]];
  // A directory group's document stays in Orca's store (dir-requirements spec §9.3): it has no export stage.
  const listed = view.summary.placement !== undefined ? stages.filter(([stage]) => stage !== "exported") : stages;
  const firstOpen = listed.findIndex(([, done]) => !done);
  return listed.map(([stage, done], index) => ({ stage, state: done ? "done" : index === firstOpen ? "current" : "ahead" }));
}

function FlowSteps(props: { view: View }): JSX.Element {
  const { t } = useTranslation();
  return (
    <ol aria-label={t("requirements.steps.label")} className="m-0 mb-3 flex list-none flex-wrap gap-2 p-0">
      {flowSteps(props.view).map(({ stage, state }, index) => (
        <li key={stage} data-step={stage} data-state={state} aria-current={state === "current" ? "step" : undefined}>
          <span className="badge" data-tone={state === "done" ? "ok" : state === "current" ? "info" : undefined}>
            {index + 1}. {t(`requirements.steps.${stage}`)}<span className="sr-only"> ({t(`requirements.steps.${state}`)})</span>
          </span>
        </li>
      ))}
    </ol>
  );
}

function Detail(props: { view: View; onCommand: OnCommand; onPrepare?: (groupId: string) => void; agents: AgentsViewV1 | null } & ModelLists & EditableDrafts): JSX.Element {
  const { t, i18n } = useTranslation();
  // A round's label by its chain position. Tester #542: a closing round says so, and a failed one names the round before
  // it (a closing round always directly follows it on the chain), whose criteria still predate the person's answers.
  const roundLabel = (r: Round, position: number): string => r.closing !== true
    ? t(r.revises === undefined ? "requirements.round" : "requirements.roundRevised", { n: position })
    : r.state === "failed" ? t("requirements.roundClosingFailed", { n: position, m: position - 1 }) : t("requirements.roundClosing", { n: position });
  const { view } = props, groupId = view.summary.groupId;
  const editable: EditableDrafts = { drafts: props.drafts, onDraft: props.onDraft };
  // Ruling R1 (#219): an open revision is a draft of its round, keyed like that round's answers.
  const owner = ownerOf(view);
  const reviseKey = (roundNo: number): string => answerKey(owner.repoId, owner.groupId, owner.requirementId, roundNo);
  const valid = view.rounds.filter((round) => round.result !== null);
  const latest = valid.at(-1)?.result ?? null;
  const round = view.rounds.at(-1) ?? null, draft = view.drafts.at(-1) ?? null;
  const short = (tokens: number): string => shortTokens(tokens);
  const accepted = (decisions: Round["glossaryDecisions"]) => new Set((decisions ?? []).filter((d) => d.accept).map((d) => d.id));
  const reason = view.summary.requirement?.waiting ?? view.summary.requirement?.reasonCode ?? null;
  const quotaResetAt = view.summary.requirement?.agentQuota?.resetAt ?? null;
  const step = view.requirement.consensus === null ? round : draft;
  // ccloop error codes spec (2026-10-15) §4.5-§4.6: a failed step names its latest failed call's ccloop code.
  const failedCall = step?.state === "failed" ? [...step.calls].reverse().find((call) => call.outcome === "failed") ?? null : null;
  const drafting = step?.state === "drafting";
  // Clarify caps spec §3.3: no next round was drafted after the latest answered one (requirementCommands.ts requirement-clarify-more).
  const stoppedClarifying = view.summary.state === "clarifying" && view.requirement.consensus === null && round !== null && round.state === "answered" && !round.closedByConsensus;
  // Spec §11.1: recovery-retry re-queues a failed or interrupted round or draft -- one the person stopped carries no reason code.
  const stalled = step?.state === "failed" || step?.state === "interrupted";
  // Final review finding 5: a stop that completed with no call in flight interrupts nothing; recovery-retry lifts it (DR15).
  // Issue 91: a partial stop (a frozen call could not hand off) is lifted the same way; an unresolved one (a frozen call's
  // outcome unknown) is not lifted, its retry asks for that outcome again (stopIntent.ts retryRequirementInTransaction).
  const stopped = view.summary.state === "clarifying" && (view.summary.stopState === "handoff-complete" || view.summary.stopState === "handoff-partial");
  const stopUnresolved = view.summary.state === "clarifying" && view.summary.stopState === "handoff-unresolved";
  // Review fix: only where the server says the retry can act (a frozen call's outcome unknown); the line stays either way.
  const retryable = (reason !== null && RETRYABLE.includes(reason)) || stalled || stopped || (stopUnresolved && view.summary.requirement?.stopRetryable === true);
  // Final review finding 4: the step's call blocked by the driver, retried on its run.
  const blockedRun = view.summary.requirement?.blockedRun ?? null;
  // Spec 2026-10-27 single-call unknown usage §9 R1: such a call's retry charges its grant (ChargeRetry), never a plain retry.
  const blockedCharge = view.summary.requirement?.blockedRunCharge ?? null;
  // ccloop error codes spec (2026-10-15) §4.6: only a blocked reason that carries a ccloop code after its prefix is explained;
  // a bare reason keeps its code alone (web/tests/requirements.test.tsx "names a blocked call's reason ...").
  const blockedWords = blockedRun?.reason?.includes(":") ? explainRunReason(blockedRun.reason) : null;
  const exportState = view.requirement.export.state;
  const archived = view.summary.archived === true;
  const archiveAllowed = view.summary.state === "clarifying" && !drafting && blockedRun === null
    && (view.summary.stopMode === null || view.summary.stopMode === "pause"
      || view.summary.stopState === "handoff-complete" || view.summary.stopState === "handoff-partial");
  const lastEntry = chainOf(view).at(-1) ?? null;
  const nextStep: NextStep | null = archived ? null
    // Spec 2026-10-27 single-call unknown usage §5 O4: a call blocked on unknown usage is settled (its grant charged), then retried.
    : blockedCharge !== null ? { key: "settle", region: "problem" }
    : blockedRun !== null || retryable || stopUnresolved ? { key: "retry", region: "problem" }
    : drafting ? { key: "waiting", region: null }
    : lastEntry !== null && lastEntry.round.state === "awaiting-answers" && lastEntry.round.result !== null && view.requirement.consensus === null
      ? { key: "answer", n: lastEntry.position, region: "answers" }
    : draft !== null && draft.state === "awaiting-review" ? { key: "review", n: draft.draftNo, region: "draft" }
    : view.requirement.acceptedDraftNo !== null && view.summary.state !== "clarifying" ? { key: "prepare", region: null }
    : view.requirement.consensus === null && round !== null && round.state === "answered" && valid.length > 0 ? { key: "consensus", region: "answers" }
    : null;
  return (
    <article aria-label={view.requirement.slug ?? groupId}>
      <h3>{view.requirement.slug ?? groupId} · {enumText("groupState", view.summary.state)}</h3>
      {nextStep !== null && <NextStepLine groupId={groupId} step={nextStep} />}
      <FlowSteps view={view} />
      {/* Tester #80: the steps end at acceptance, so say where the work went from here. A link, never a jump. */}
      {view.requirement.acceptedDraftNo !== null && view.summary.state !== "clarifying" && (
        <p data-testid="requirement-became-group">{t("requirements.becameGroup")} <a href={formatRoute({ kind: "group", section: "tasks", groupId, region: null, taskId: null })}>{t("requirements.openGroup")}</a></p>
      )}
      {view.requirement.acceptedDraftNo !== null && view.summary.state !== "clarifying" &&
        <div className={`${actionRow} mb-2`}><button type="button" onClick={() => props.onPrepare?.(groupId)}>{t("requirements.goToPreparation")}</button></div>}
      {/* Tester #355: a closed group (done, from this requirement) says so and offers its own undo. */}
      {archived ? view.summary.archiveKind === "closed" ? <section aria-label={t("control.group.closedRegion")}>
        <p>{t("control.group.closedBanner")}</p>
        <button type="button" onClick={() => props.onCommand({ verb: "unclose-group", groupId, expectedRevision: revisionOf(view), payload: {} })}>{t("control.group.unclose")}</button>
      </section> : <section aria-label={t("control.group.archivedRegion")}>
        <p>{t("control.group.archivedBanner")}</p>
        <button type="button" onClick={() => props.onCommand({ verb: "unarchive-group", groupId, expectedRevision: revisionOf(view), payload: {} })}>{t("control.group.unarchive")}</button>
      </section> : archiveAllowed && <div className={`${actionRow} mb-2`}><button type="button" onClick={() => props.onCommand({ verb: "archive-group", groupId, expectedRevision: revisionOf(view), payload: {} })}>{t("control.group.archive")}</button></div>}
      {/* Issue #74: the idea as the person wrote it, in every state, so each round can be read against it. */}
      {/* Tester #28: once a round is answered the current understanding leads, so the idea folds -- its summary keeps the
          idea's start on screen, so a round can still be read against it (#74). */}
      <section aria-label={t("requirements.originalIdea")}>
        {view.rounds.some((r) => r.state === "answered") ? (
          <details className="requirement-idea">
            <summary><h4 className="inline">{t("requirements.originalIdea")}</h4> <span>{goalSummary(view.requirement.idea)}</span></summary>
            <p className="requirement-text whitespace-pre-wrap wrap-anywhere">{view.requirement.idea}</p>
          </details>
        ) : <><h4>{t("requirements.originalIdea")}</h4><p className="requirement-text whitespace-pre-wrap wrap-anywhere">{view.requirement.idea}</p></>}
      </section>
      <section aria-label={t("requirements.understanding")}>
        <h4>{t("requirements.understanding")}</h4>
        <p>{latest?.statement ?? t("requirements.nothingYet")}</p>
        {/* #542 (spec 2026-12-02 edit-accepted-criterion-lite §2.5): an amended criterion shows its current text, with the
            accepted text and the person's reason under it. */}
        <h5>{t("requirements.criteria")}</h5><ul>{(latest?.acceptanceCriteria ?? []).map((c) => {
          const last = (view.requirement.criterionAmendments ?? []).filter((a) => a.ac === c.id).at(-1);
          return <li key={c.id}>{c.id}: {last?.text ?? c.text}{last !== undefined && <p role="note" data-testid={`requirement-criterion-amended-${c.id}`}>{t("requirements.criterionAmended", { n: last.n, by: last.by, at: last.at, from: c.text, note: last.note })}</p>}</li>;
        })}</ul>
        {/* Tester #548: the latest round states no delivery order after an earlier one stated one, so the split will be free. */}
        {view.summary.requirement?.deliveryOrderDropped !== undefined && <p role="note" data-tone="warn" data-testid="requirement-delivery-order-dropped">{t("requirements.deliveryOrderDropped", { n: view.summary.requirement.deliveryOrderDropped.stated, m: view.summary.requirement.deliveryOrderDropped.latest })}</p>}
        {/* Issue #83: the supporting detail folds away under one summary. */}
        <details>
          <summary>{t("requirements.moreDetails")}</summary>
          <h5>{t("requirements.glossary")}</h5><ul>{valid.flatMap((r) => r.result!.glossary.filter((e) => accepted(r.glossaryDecisions).has(e.id))).map((e) => <li key={e.id}>{e.term}: {e.definition}</li>)}</ul>
          <h5>{t("requirements.decisions")}</h5><ul>{valid.flatMap((r) => r.result!.adrs.filter((a) => accepted(r.adrDecisions).has(a.id))).map((a) => <li key={a.id}>{a.id} {a.title}</li>)}</ul>
          <h5>{t("requirements.openBranches")}</h5><ul>{(latest?.openBranches ?? []).map((branch) => <li key={branch}>{branch}</li>)}</ul>
        </details>
        {/* Issue #79: short figures; `reserved` is the grant held by calls in flight (requirementRecords.ts), never a cap. */}
        {/* Tester #35: at 80% of a finite limit the line turns warn, before the next call is refused for budget. */}
        <p data-testid="requirement-budget" data-tone={view.ledger.limit.tokens !== null && view.ledger.used.tokens >= view.ledger.limit.tokens * NEAR_LIMIT ? "warn" : undefined}>{t("requirements.budget", { used: short(view.ledger.used.tokens), limit: view.ledger.limit.tokens===null?t("budget.unlimited"):short(view.ledger.limit.tokens) })}
          <span title={t("requirements.heldTip")}>{t("requirements.held", { reserved: short(view.ledger.reserved.tokens) })}</span></p>
        {view.ledger.limit.tokens!==null&&<progress max={view.ledger.limit.tokens} value={view.ledger.used.tokens} />}
        {view.ledger.usageUnknown && <p role="status">{t("requirements.usageUnknown")}</p>}
        {(view.ledger.approximateRuns ?? 0) > 0 && <p role="note" data-testid="requirement-usage-approximate">{t("requirements.usageApproximate", { count: view.ledger.approximateRuns ?? 0 })}</p>}
      </section>
      <ClarifySize view={view} onCommand={props.onCommand} editable={!archived && view.summary.state === "clarifying" && view.requirement.consensus === null} />
      <div id={overviewRegionId("requirement", groupId, "problem")} tabIndex={-1} data-overview-region="problem">
      {!archived && (reason !== null || retryable || stopUnresolved) && (
        <p role="alert">{reason !== null && <>{reason}{isReason(reason) ? ` · ${t(`requirements.reason.${reason}`, { groupId })}` : ""} </>}
          {/* Dogfood finding (1): the reset the provider's text named, when it named one. */}
          {/* Review M9: in the app's language, not the browser's. */}
          {quotaResetAt != null && <>{t("requirements.quotaResetsAt", { at: new Date(quotaResetAt).toLocaleString(i18n.language) })} </>}
          {stopped && <>{t("requirements.stopped")} </>}
          {stopUnresolved && <>{t("requirements.stopUnresolved")} </>}
          {retryable && <button type="button" onClick={() => props.onCommand({ verb: "recovery-retry", groupId, expectedRevision: revisionOf(view), payload: { scope: "group", groupId } })}>{t("requirements.retry")}</button>}
        </p>
      )}
      {!archived && failedCall?.reason != null && <p role="status">{failedCall.reason}{explainBesideCode(failedCall.reason) !== null ? ` · ${explainBesideCode(failedCall.reason)}` : ""}{failedCall.detail !== undefined ? ` · ${failedCall.detail}` : ""}</p>}
      {!archived && blockedRun !== null && (
        <p role="alert">{blockedRun.reason !== null && <>{blockedRun.reason}{blockedWords !== null ? ` · ${blockedWords}` : ""} · </>}
          {blockedCharge !== null ? <ChargeRetry charge={blockedCharge}
            onCharge={() => props.onCommand({ verb: "recovery-retry", groupId, expectedRevision: revisionOf(view), payload: { scope: "run", runId: blockedRun.runId, acknowledge: "charge-remaining-grant" } })}
            onChargeFloor={() => props.onCommand({ verb: "recovery-retry", groupId, expectedRevision: revisionOf(view), payload: { scope: "run", runId: blockedRun.runId, acknowledge: "charge-observed-floor" } })} /> : <>{t("requirements.blockedRun")}{" "}
          <button type="button" onClick={() => props.onCommand({ verb: "recovery-retry", groupId, expectedRevision: revisionOf(view), payload: { scope: "run", runId: blockedRun.runId } })}>{t("requirements.retryRun")}</button></>}
        </p>
      )}
      {!archived && blockedRun?.reason != null && AGENT_BLOCK.test(blockedRun.reason) && <SetAgent view={view} agents={props.agents} onCommand={props.onCommand} preferences={props.preferences ?? null}
        {...(props.models === undefined ? {} : { models: props.models })} {...(props.onModels === undefined ? {} : { onModels: props.onModels })} />}
      {!archived && reason === BUDGET_EXHAUSTED && <RaiseLimit view={view} onCommand={props.onCommand} {...editable} />}
      </div>
      <section id={overviewRegionId("requirement", groupId, "answers")} tabIndex={-1} data-overview-region="answers" aria-label={t("requirements.rounds")}>
        <h4>{t("requirements.rounds")}</h4>
        {chainOf(view).map(({ round: r, position, superseded }) => {
          // Issue #83: the round waiting on the person stands out (warn: needs action) and is open; answered ones fold.
          const pending = !archived && r.state === "awaiting-answers" && r.result !== null && view.requirement.consensus === null;
          const answered = r.state === "answered" && r.result !== null && r.answers !== null && !r.closedByConsensus;
          // Spec §10.3: an answered round on the chain may be revised until a split is accepted (requirement-already-accepted).
          const revisable = !archived && r.state === "answered" && r.result !== null && r.answers !== null && view.requirement.acceptedDraftNo === null && view.summary.stopState === null;
          const later = chainOf(view).filter((entry) => entry.position > position).map((entry) => ({ roundNo: entry.round.roundNo, position: entry.position }));
          return (
            <details key={r.roundNo} className={roundBox} open={pending || (!answered && r === round)} data-tone={pending ? "warn" : undefined}>
              <summary className={roundSummary}>{roundLabel(r, position)} · {enumText("roundState", r.state)}{r.result !== null ? ` · ${t("requirements.questionCount", { n: r.result.questions.length })}` : ""}</summary>
              {r.reason !== undefined && <p>{t("requirements.revisedBecause", { reason: r.reason })}</p>}
              {pending && <RoundForm view={view} round={r} onCommand={props.onCommand} {...editable} />}
              {answered ? <AnsweredRound round={r} /> : !pending && r.answers?.map((a) => <p key={a.id}>{a.id}: {a.text}</p>)}
              {revisable && <ReviseRound round={r} position={position} later={later}
                draft={props.drafts.revise[reviseKey(r.roundNo)]} onDraft={(next) => props.onDraft("revise", reviseKey(r.roundNo), next)}
                onRevise={(payload) => props.onCommand({ verb: "requirement-revise", groupId: view.summary.groupId, expectedRevision: revisionOf(view), payload })} />}
              {superseded.map((s) => (
                <details key={s.roundNo} className={roundBox}>
                  <summary className={roundSummary}>{t("requirements.superseded", { n: s.roundNo })} · {enumText("roundState", s.state)}</summary>
                  {s.state === "answered" && s.result !== null && s.answers !== null ? <AnsweredRound round={s} /> : s.answers?.map((a) => <p key={a.id}>{a.id}: {a.text}</p>)}
                </details>
              ))}
            </details>
          );
        })}
        {!archived && drafting && view.summary.stopState === null && (
          <p role="status">{view.requirement.consensus === null ? t("requirements.draftingRound", { n: (step as Round).roundNo }) : t("requirements.draftingSplit", { n: (step as Draft).draftNo })}
            {view.draftingSince != null && <> <Elapsed since={view.draftingSince} /></>}{" "}
            <button type="button" onClick={() => props.onCommand({ verb: "handoff-stop", groupId, expectedRevision: revisionOf(view), payload: {} })}>{t("requirements.stop")}</button></p>
        )}
        {/* Clarify caps spec §3.3: clarification stopped (the cap, or nothing left to ask); one more round on request. */}
        {!archived && stoppedClarifying && round !== null && (
          <p role="note">{view.clarify?.stoppedAtCap === true ? t("requirements.stoppedAtCap", { n: round.roundNo }) : t("requirements.frontierEmpty")}{" "}
            <button type="button" onClick={() => props.onCommand({ verb: "requirement-clarify-more", groupId, expectedRevision: revisionOf(view), payload: { roundNo: round.roundNo } })}>{t("requirements.clarifyMore")}</button></p>
        )}
        {!archived && view.requirement.consensus === null && round !== null && ["answered", "awaiting-answers", "failed", "interrupted"].includes(round.state) && valid.length > 0 && <Consensus view={view} round={round} onCommand={props.onCommand} {...editable} />}
      </section>
      <div id={overviewRegionId("requirement", groupId, "draft")} tabIndex={-1} data-overview-region="draft">
      {[...view.drafts].sort((a, b) => b.draftNo - a.draftNo).map((d, index) => <DraftReview key={d.draftNo} view={view} draft={d} current={index === 0} onCommand={props.onCommand} archived={archived} {...editable} />)}
      <section aria-label={t("requirements.document")}>
        {/* Tester #32: while clarifying the document is only the idea's stub, so it folds; from consensus on it is the
            requirement's real product and is open. */}
        <details className="requirement-document" open={view.requirement.consensus !== null}>
          <summary><h4 className="inline">{t("requirements.document")}</h4></summary>
          <DocumentText text={view.document} contentLanguage={view.requirement.contentLanguage} consensusAt={view.requirement.consensus?.at ?? null} />
        </details>
        {/* Dir-requirements spec §9.3: a dir group's document stays in Orca's store, never in the folder. */}
        {view.summary.placement !== undefined
          ? <p>{t("requirements.exportKept")}</p>
          : exportState !== "not-due" && <p>{t("requirements.export", { state: enumText("exportState", exportState) })}{view.requirement.export.commit !== null ? ` · ${t("requirements.exportCommit", { commit: view.requirement.export.commit })}` : ""}</p>}
        {/* Spec §9.3: start is refused until the export is done; this says why before anyone presses Start. */}
        {exportState === "pending" && <p role="status">{EXPORT_PENDING} · {t(`requirements.reason.${EXPORT_PENDING}`, { groupId })}</p>}
      </section>
      </div>
    </article>
  );
}

/**
 * Issue #73: a refusal in the reader's words. A ccloop failure is explained by ccloop's own code with its detail (as
 * RefusalNotice does), and a refused estimator selection adds the words for the ccloop code it names, with the failed
 * probe's ccloop stderr when it had one (src/control/profiles.ts probeFailureDetail). Issues #70, #58: a refusal by
 * Orca's own estimator check is said as that check's, not ccloop's.
 */
function refusalWords(refusal: ControlRefusal): string {
  const check = refusal.code === "agent-selection-rejected" ? explainEstimatorCheck(refusal.message) : null;
  if (check !== null) return check;
  const text = explainRefusal(refusal).text;
  const words = refusal.code === "agent-selection-rejected" ? explainEstimatorRejection(refusal.message) : null;
  return words === null ? text : `${text} · ${words}`;
}

const LIST_NAME_MAX = 60;
// #355 review (I2): a closed group (the terminal mark's closed kind; `archived` is true for both kinds) has its own part.
const REQUIREMENT_PARTS = ["active", "finished", "closed", "archived"] as const;
type RequirementPart = (typeof REQUIREMENT_PARTS)[number];
const partOf = (group: ControlSummaryV1["groups"][number]): RequirementPart => (group.archived === true ? group.archiveKind === "closed" ? "closed" : "archived"
  : group.state === "clarifying" ? "active" : "finished");

/**
 * Issues #75, #78: a listed requirement is named by its slug, else by the start of its idea on one line (the summary's
 * goal is a clarifying group's idea); null when neither is known, and the group id names it as before.
 */
function listName(group: ControlSummaryV1["groups"][number]): string | null {
  // Tester #1: the id stays (it is the group's key and its work branch); the list names it as the cards do, by the
  // clarify round's short title first (CardGoal), then the slug, then the idea.
  const title = group.requirement?.title?.trim() ?? "";
  if (title !== "") return title;
  const slug = group.requirement?.slug ?? null;
  if (slug !== null) return slug;
  if (group.goal === undefined) return null;
  const chars = Array.from(group.goal.replace(/\s+/g, " ").trim());
  if (chars.length === 0) return null;
  return chars.length > LIST_NAME_MAX ? `${chars.slice(0, LIST_NAME_MAX).join("")}…` : chars.join("");
}

export function RequirementsPanel(props: { focus?: Extract<OverviewTarget, { kind: "requirement" }> | null; config: ControlConfigV1; summary: ControlSummaryV1; views: Record<string, RequirementViewV1>; selected: string | null;
  agents: AgentsViewV1 | null; language: PanelLanguage; onSelect: (groupId: string) => void;
  models?: (installationId: string) => ModelListState | undefined; onModels?: (installationId: string) => void;
  /** Issue #220: the operator's agent preferences (null: not read yet), so the forms say what an unchosen agent or model runs. */
  preferences?: OperatorPreferencesV1 | null;
  onPrepare?: (groupId: string) => void;
  onGroupAction?: (groupId: string, verb: GroupCardVerb, repoId: string) => void;
  groupRefusals?: Record<string, ControlRefusal>;
  /** `submitted` names the draft a success may clear, when it is still unchanged (spec §11 R2). */
  onCommand: (action: ControlAction, submitted?: Submitted) => void;
  /** The control state's last refusal: a refused requirement command is explained here, where it was pressed. */
  refusal?: ControlRefusal | null;
  /** #548/#617: the edges the last `apply-parallel` kept because the delivery checks need them (App's keptForDeliveryOf). */
  kept?: KeptForDelivery | null;
  /** Project switcher spec D4: the chosen project's control repository, and how choosing one here moves the selection. */
  repoId?: string | null; onRepo?: (repoId: string) => void;
  /** Project filtering spec §5: which requirements are listed, as in Task control (undefined: all, as before). */
  scope?: GroupScope; repoLabel?: (repoId: string) => string;
  /** Spec §6: the repositories a new requirement may target in All projects. */
  targets?: readonly string[];
  /** Spec §11 R2: the App-owned draft store; without it (a panel rendered on its own) the panel keeps its own. */
  drafts?: DetailDrafts; onDraft?: EditableDrafts["onDraft"];
  /** #646e spec §3 item 2: the server's terminal counts; when given, the Closed and Archived parts count from these only. */
  terminalCounts?: readonly TerminalCountV1[];
  /** #646e spec §3 item 3: told whether the chosen part shows terminal requirements, so they load only then. */
  onTerminalWanted?: (wanted: boolean) => void }): JSX.Element {
  const { t } = useTranslation();
  const scope = props.scope;
  const [ownDrafts, setOwnDrafts] = useState<DetailDrafts>(EMPTY_DRAFTS);
  const owned = props.drafts !== undefined && props.onDraft !== undefined;
  const editable: EditableDrafts = owned
    ? { drafts: props.drafts!, onDraft: props.onDraft! }
    : { drafts: ownDrafts, onDraft: <S extends DraftSlot>(slot: S, key: string, value: DetailDrafts[S][string]) => setOwnDrafts((all) => setDraft(all, slot, key, value)) };
  // Only the store's owner can clear a submitted draft, so only it is told which one was submitted.
  const onCommand: OnCommand = owned ? props.onCommand : (action) => props.onCommand(action);
  const [part, setPart] = useState<RequirementPart>("active");
  const listed = props.summary.groups.filter((group) => group.requirement !== undefined && (scope === undefined || inScope(scope, group.repoId)));
  // Tester #115: a requirement past clarifying needs no person here, so the list starts without it; the open one stays
  // listed, since a link can open it. Human ruling, session 663fb68e: one row of filters, not two overlapping boxes.
  // #355 review (I2): the open one is kept only while it is live -- a closed or archived one waits for its own part.
  const shown = listed.filter((group) => partOf(group) === part || (group.groupId === props.selected && partOf(group) !== "closed" && partOf(group) !== "archived"));
  const view = props.selected === null ? undefined : props.views[props.selected];
  const refusal = props.refusal ?? null;
  const counts = props.terminalCounts;
  const partCount = (option: RequirementPart): number => counts !== undefined && (option === "closed" || option === "archived")
    ? terminalCountIn(counts, scope, { kind: option, requirement: true }) : listed.filter((group) => partOf(group) === option).length;
  // #646e spec §7.6: the empty state counts the open requirements in scope plus every terminal one the server counted.
  const none = counts === undefined ? listed.length === 0
    : listed.filter((group) => group.archived !== true).length + terminalCountIn(counts, scope, { requirement: true }) === 0;
  const onTerminalWanted = props.onTerminalWanted;
  useEffect(() => { onTerminalWanted?.(part === "closed" || part === "archived"); }, [part, onTerminalWanted]);
  return (
    <section aria-label={t("requirements.title")} className="requirements">
      <h2>{t("requirements.title")}</h2>
      {/* Issue 94 review fix: an unreadable group that holds (or may hold) a requirement is named here too. */}
      {(props.summary.unreadable ?? []).filter((row) => row.requirement !== false).map((row) => (
        <p role="alert" data-tone="warn" key={row.groupId}>{t("control.unreadableGroup", { groupId: row.groupId, reason: row.reason })}</p>
      ))}
      {/* Issue #220 follow-up: the words lead; the code stays after them for a search or a report. */}
      {refusal !== null && <p role="alert">{isReason(refusal.code) ? t(`requirements.reason.${refusal.code}`, { groupId: props.selected ?? "" }) : refusalWords(refusal)} · {refusal.code}</p>}
      {props.kept != null && props.kept.groupId === props.selected && <p role="status" data-kept-for-delivery>{t("requirements.keptForDelivery", {
        n: props.kept.nextDraftNo, count: props.kept.edges.length, edges: props.kept.edges.map((edge) => `${edge.before} → ${edge.after} (${edge.reasons.join(", ")})`).join("; ") })}</p>}
      <div className="split">
        <nav aria-label={t("requirements.list")}>
          {/* Tester #36: the form to start one sits above the list, not after however many requirements there are. */}
          <NewRequirement config={props.config} agents={props.agents} language={props.language} onCommand={onCommand} repoId={props.repoId} onRepo={props.onRepo} preferences={props.preferences ?? null}
            {...(props.models === undefined ? {} : { models: props.models })} {...(props.onModels === undefined ? {} : { onModels: props.onModels })}
            scope={scope} targets={props.targets} repoLabel={props.repoLabel} {...editable} />
          <div role="group" aria-label={t("requirements.filter.region")} className={groupFilter}>
            {REQUIREMENT_PARTS.map((option) => (
              <button key={option} type="button" aria-pressed={part === option} onClick={() => setPart(option)}>
                {t(`requirements.filter.${option}`, { n: partCount(option) })}
              </button>
            ))}
          </div>
          {scope?.kind === "unresolved" ? <p role="note">{t("project.listUnavailable")}</p> : none ? <p>{t("requirements.none")}</p> : shown.length === 0 && <p>{t("requirements.filter.empty")}</p>}
          {shown.map((group) => (
            <GroupActionsMenu key={group.groupId} group={group} onOpen={() => props.onSelect(group.groupId)} onAction={props.onGroupAction}
              refusal={group.groupId === props.selected ? null : props.groupRefusals?.[group.groupId]}>{(onContextMenu) => (
            <button type="button" className="mb-2 min-w-0 flex-1 pr-[48px]" title={listName(group) === null ? undefined : group.groupId} aria-current={group.groupId === props.selected} onClick={() => props.onSelect(group.groupId)} onContextMenu={onContextMenu}>
              {listName(group) ?? group.groupId} · {enumText("groupState", group.state)}
              {scope?.kind === "all" ? ` · ${props.repoLabel?.(group.repoId) ?? group.repoId}` : ""}
            </button>
            )}</GroupActionsMenu>
          ))}
        </nav>
        {view !== undefined && <Detail view={view} onCommand={onCommand} onPrepare={props.onPrepare} agents={props.agents} preferences={props.preferences ?? null}
          {...(props.models === undefined ? {} : { models: props.models })} {...(props.onModels === undefined ? {} : { onModels: props.onModels })} {...editable} />}
      </div>
    </section>
  );
}
