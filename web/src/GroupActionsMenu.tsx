import { useId, useState, type JSX, type MouseEvent } from "react";
import { useTranslation } from "react-i18next";
import type { TaskHistoryCard } from "../../src/contracts/taskHistoryProtocol.js";
import type { GroupSummaryV1 } from "./controlTypes.js";
import type { ControlRefusal } from "./controlState.js";
import type { GroupCardVerb } from "./controlApi.js";
import { cardDispatchVerb } from "./groupCategory.js";
import { RefusalNotice } from "./RefusalNotice.js";
import { groupCardRow, groupMore } from "./ui/classes.js";
import { Menu, MenuItem } from "./ui/Menu.js";

export function cardArchivePending(group: GroupSummaryV1): boolean {
  if (group.archived) return false;
  if (group.stopState === "handoff-pending" || group.stopState === "handoff-unresolved") return true;
  if (group.requirement?.roundState === "drafting" || group.requirement?.draftState === "drafting" || group.requirement?.blockedRun !== null && group.requirement?.blockedRun !== undefined) return true;
  return (group.counts?.running ?? 0) + (group.counts?.settling ?? 0) > 0;
}

/** A card's visible button and context gesture share one menu and one owner. */
export function GroupActionsMenu(props: {
  group: GroupSummaryV1 | TaskHistoryCard;
  onOpen: () => void;
  onAction?: (groupId: string, verb: GroupCardVerb, repoId: string) => void;
  refusal?: ControlRefusal | null;
  /** Spec 2026-10-13-unmetered-usage-settlement §B.3: archive-run-active is resolved from the group's dispatch controls. */
  onOpenDispatch?: () => void;
  /** Tester #94: where given (the Board), the menu also pauses or resumes, as a drag would (cardDispatchVerb). */
  onDispatch?: (verb: "pause-dispatch" | "resume-dispatch") => void;
  children: (onContextMenu: (event: MouseEvent<HTMLElement>) => void) => JSX.Element;
}): JSX.Element {
  const { t } = useTranslation();
  const ownerDescriptionId = useId();
  const [open, setOpen] = useState(false);
  const group = props.group;
  const dispatchVerb = props.onDispatch === undefined || "kind" in group ? null : cardDispatchVerb(group);
  const archivePending = !("kind" in group) && cardArchivePending(group);
  const archiveBlocked = props.onAction === undefined || archivePending;
  const context = (event: MouseEvent<HTMLElement>): void => { event.preventDefault(); setOpen(true); };
  // Tester #355: archive and close are the terminal mark's two kinds, each with its own undo; a mark of one kind converts to
  // the other (human ruling 「同意允许互转」). Close is offered on a done group only (the server refuses any other).
  const kind = "kind" in group ? group.kind : group.archived === true ? group.archiveKind ?? "archived" : null;
  const archiveVerb: GroupCardVerb = kind === "archived" ? "unarchive-group" : "archive-group";
  const storedState = "kind" in group ? group.storedState : group.storedState ?? group.state;
  const closeVerb: GroupCardVerb | null = kind === "closed" ? "unclose-group" : storedState === "done" ? "close-group" : null;
  return <div className={`group-card-row ${groupCardRow}`}>
    {props.children(context)}
    <span id={ownerDescriptionId} className="sr-only">{t("control.groupMenu.owner", { groupId: props.group.groupId })}</span>
    <Menu open={open} onOpenChange={setOpen}
      trigger={<button type="button" className={`group-more ${groupMore}`} aria-label={t("control.groupMenu.more")} aria-describedby={ownerDescriptionId}>⋯</button>}>
      <MenuItem onSelect={props.onOpen}>{t("control.groupMenu.open")}</MenuItem>
      {dispatchVerb !== null && (
        <MenuItem onSelect={() => props.onDispatch?.(dispatchVerb)}>{t(dispatchVerb === "pause-dispatch" ? "control.group.pause" : "control.group.resume")}</MenuItem>
      )}
      <MenuItem disabled={archiveBlocked} describedBy={archiveBlocked ? `archive-reason-${props.group.groupId}` : undefined}
        onSelect={() => props.onAction?.(props.group.groupId, archiveVerb, props.group.repoId)}>
        {t(archiveVerb === "unarchive-group" ? "control.group.unarchive" : "control.group.archive")}
      </MenuItem>
      {closeVerb !== null && (
        <MenuItem disabled={archiveBlocked} describedBy={archiveBlocked ? `archive-reason-${props.group.groupId}` : undefined}
          onSelect={() => props.onAction?.(props.group.groupId, closeVerb, props.group.repoId)}>
          {t(closeVerb === "unclose-group" ? "control.group.unclose" : "control.group.close")}
        </MenuItem>
      )}
      {archiveBlocked && <small id={`archive-reason-${props.group.groupId}`}>{t(archivePending ? "control.groupMenu.archivePending" : "control.groupMenu.archiveUnavailable")}</small>}
      <MenuItem onSelect={() => { void navigator.clipboard?.writeText(props.group.groupId); }}>{t("control.groupMenu.copyId")}</MenuItem>
    </Menu>
    {props.refusal && <RefusalNotice refusal={props.refusal} testId={`card-refusal-${props.group.groupId}`} />}
    {props.refusal?.code === "archive-run-active" && props.onOpenDispatch && <button type="button" className="ms-0" onClick={props.onOpenDispatch}>{t("control.groupMenu.openDispatch")}</button>}
  </div>;
}
