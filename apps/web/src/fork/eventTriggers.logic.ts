import { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ScheduledTaskEventSchedule } from "@t3tools/contracts/fork";
import type { MilestoneEventType } from "@t3tools/contracts/milestones";
import type { ScheduledTaskSchedule } from "@t3tools/contracts/scheduledTask";
import { mSource, msg, type Msg } from "gt-react";

import type { MessageResolver } from "../i18n/messages";

/** The project filter as the form offers it; "custom" keeps a list an agent saved. */
export type EventProjectScope = "task" | "any" | "custom";

export interface EventTriggerDraft {
  readonly events: ReadonlyArray<MilestoneEventType>;
  readonly outcomes: ReadonlyArray<string>;
  readonly projectScope: EventProjectScope;
  readonly customProjectIds: ReadonlyArray<ProjectId>;
}

export const EVENT_TRIGGER_DRAFT_DEFAULT: EventTriggerDraft = {
  events: ["thread.run_settled"],
  outcomes: [],
  projectScope: "task",
  customProjectIds: [],
};

/** The kinds the form offers. Others an agent saves still show, by their type name. */
export const EVENT_KIND_LABELS: ReadonlyArray<readonly [MilestoneEventType, string | Msg]> = [
  ["thread.run_settled", msg("A turn ends")],
  ["thread.needs_input", msg("An agent needs input")],
  ["pr.watch_wake", msg("A watched pull request wakes")],
  ["workflow.needs_input", msg("A workflow asks a question")],
  ["workflow.run_paused", msg("A workflow run pauses")],
  ["workflow.run_ended", msg("A workflow run ends")],
];

const EVENT_OUTCOME_LABELS: ReadonlyArray<readonly [string, string | Msg]> = [
  ["completed", msg("Completed")],
  ["failed", msg("Failed")],
  ["interrupted", msg("Interrupted")],
  ["cancelled", msg({ context: "how a turn ended" })`Cancelled`],
];

export function eventTriggerDraft(
  schedule: ScheduledTaskSchedule,
  projectId: string,
): EventTriggerDraft {
  if (schedule.type !== "event") return EVENT_TRIGGER_DRAFT_DEFAULT;
  const projectIds = schedule.projectIds;
  return {
    events: schedule.events,
    outcomes: schedule.outcomes ?? [],
    projectScope:
      projectIds === undefined
        ? "any"
        : projectIds.length === 1 && projectIds[0] === projectId
          ? "task"
          : "custom",
    customProjectIds: projectIds ?? [],
  };
}

export function eventTriggerDraftErrors(
  draft: EventTriggerDraft,
  resolve: MessageResolver = mSource,
) {
  return draft.events.length > 0
    ? []
    : [
        {
          title: resolve(msg("No event picked")),
          description: resolve(msg("Pick at least one event that runs this task.")),
        },
      ];
}

/** `projectId` is the task's, which "task" follows when the task moves. */
export function eventScheduleFromDraft(
  draft: EventTriggerDraft,
  projectId: string,
): ScheduledTaskEventSchedule | null {
  if (draft.events.length === 0) return null;
  const projectIds =
    draft.projectScope === "any"
      ? undefined
      : draft.projectScope === "task"
        ? [ProjectId.make(projectId)]
        : draft.customProjectIds;
  return {
    type: "event",
    events: draft.events,
    ...(draft.outcomes.length > 0 ? { outcomes: draft.outcomes } : {}),
    ...(projectIds === undefined ? {} : { projectIds }),
  };
}

export function eventKindLabel(
  kind: MilestoneEventType,
  resolve: MessageResolver = mSource,
): string {
  const label = EVENT_KIND_LABELS.find(([value]) => value === kind)?.[1];
  return label === undefined ? kind : resolve(label);
}

/** The offered outcomes, then any others an agent saved, so every active filter can be removed. */
export function eventOutcomeChoices(saved: ReadonlyArray<string>): ReadonlyArray<string> {
  const offered = EVENT_OUTCOME_LABELS.map(([outcome]) => outcome);
  return [...offered, ...saved.filter((outcome) => !offered.includes(outcome))];
}

export function eventOutcomeLabel(outcome: string, resolve: MessageResolver = mSource): string {
  const label = EVENT_OUTCOME_LABELS.find(([value]) => value === outcome)?.[1];
  return label === undefined ? outcome : resolve(label);
}

export function eventScheduleLabel(
  schedule: ScheduledTaskEventSchedule,
  resolve: MessageResolver = mSource,
): string {
  const events = schedule.events.map((kind) => eventKindLabel(kind, resolve)).join(", ");
  return resolve(msg`When: ${{ events }}`);
}
