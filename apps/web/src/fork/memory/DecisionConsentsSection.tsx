import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { DecisionChoice } from "@t3tools/contracts/fork";
import { useGT } from "gt-react";
import { useState } from "react";

import {
  SettingResetButton,
  SettingsRow,
  SettingsSection,
} from "../../components/settings/settingsLayout";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../../components/ui/select";
import { useProjects } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { DecisionChoiceSelect } from "./DecisionChoiceSelect";
import { DecisionModelRow } from "./DecisionModelRow";
import { setDecisionConsent } from "./decisionConsentCommand";
import {
  ALL_PROJECTS_CHOICES,
  CONSENT_POINTS,
  type LessonChoice,
  hasOwnChoice,
  lessonChoice,
  lessonProjects,
  lessonsModelNote,
} from "./lessons.logic";
import { decisionsStatus } from "./LessonsSection";

type ConsentPoint = (typeof CONSENT_POINTS)[number];

/** Settings > Memory: which questions the decision model may answer, for every project or one. */
export function DecisionConsentsSection({
  environmentId,
  showModelPicker = false,
}: {
  readonly environmentId: EnvironmentId;
  /** The picker otherwise lives in Lessons, which is hidden while memory is off. */
  readonly showModelPicker?: boolean;
}) {
  const gt = useGT();
  const query = useEnvironmentQuery(decisionsStatus({ environmentId, input: {} }));
  const canWrite = useAtomValue(setDecisionConsent.permissionAtom(environmentId));
  const setConsent = useAtomCommand(setDecisionConsent);
  const projects = lessonProjects(useProjects(), environmentId);
  const [point, setPoint] = useState<ConsentPoint>("modelRouting");
  const note = lessonsModelNote(query.data);
  const points = {
    modelRouting: {
      title: gt`Scheduled task model`,
      description: gt`Which model a scheduled task's new thread starts on when its own is near a usage limit.`,
    },
    memoryNarrowing: {
      title: gt`Memory facts`,
      description: gt`Drops saved facts that do not help with the message. It never adds one or touches your rules.`,
    },
    wakeSuppression: {
      title: gt`Monitor wakes`,
      description: gt`Holds back a monitor wake whose check output needs nothing from the agent. A failing check always wakes.`,
    },
    riskAnnotation: {
      title: gt`Tool call risk`,
      description: gt`May raise how risky an approval says a tool call is, never lower it.`,
    },
  } satisfies Record<ConsentPoint, { title: string; description: string }>;
  const labels = {
    off: gt({ context: "a decision question for a project" })`Off`,
    local: gt`Local model only`,
    remote: gt`Any model`,
  } satisfies Record<LessonChoice, string>;
  const disabled = !canWrite || query.data === null;
  const save = (projectId: ProjectId | null, source: DecisionChoice | null) =>
    void setConsent({ environmentId, input: { point, projectId, source } }).then(query.refresh);

  return (
    <SettingsSection
      id="memory-decision-consents"
      title={gt({ context: "settings section" })`Decision consents`}
    >
      {showModelPicker ? (
        <DecisionModelRow environmentId={environmentId} onChanged={query.refresh} />
      ) : null}
      <SettingsRow
        title={gt`Question`}
        description={points[point].description}
        control={
          <Select
            value={point}
            onValueChange={(value) => {
              const next = CONSENT_POINTS.find((option) => option === value);
              if (next !== undefined) setPoint(next);
            }}
          >
            <SelectTrigger aria-label={gt`Decision question`} className="min-w-40" size="xs">
              <SelectValue>{points[point].title}</SelectValue>
            </SelectTrigger>
            <SelectPopup>
              {CONSENT_POINTS.map((option) => (
                <SelectItem key={option} value={option}>
                  {points[option].title}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        }
      />
      <SettingsRow
        title={gt`All projects`}
        description={
          note === "none"
            ? gt`No decision model is set, so every question uses its fixed rule.`
            : note === "remote"
              ? gt`The decision model is not on this machine or network, so only projects set to Any model ask it.`
              : gt`Without your consent a question uses its fixed rule. A project's own choice below wins, and Any model is allowed one project at a time. Granting and withdrawing are written to the audit log.`
        }
        control={
          <DecisionChoiceSelect
            value={lessonChoice(query.data, null, point)}
            labels={labels}
            choices={ALL_PROJECTS_CHOICES}
            ariaLabel={gt`${{ question: points[point].title }} for all projects`}
            disabled={disabled}
            onChange={(next) => save(null, next === "off" ? null : next)}
          />
        }
      />
      {projects.map((project) => (
        <SettingsRow
          key={project.id}
          title={project.title}
          resetAction={
            canWrite && hasOwnChoice(query.data, point, project.id) ? (
              <SettingResetButton
                ariaLabel={gt`Use the all projects choice for ${{ project: project.title }}`}
                onClick={() => save(project.id, null)}
              />
            ) : null
          }
          control={
            <DecisionChoiceSelect
              value={lessonChoice(query.data, project.id, point)}
              labels={labels}
              ariaLabel={gt`${{ question: points[point].title }} for ${{ project: project.title }}`}
              disabled={disabled}
              onChange={(next) => save(project.id, next)}
            />
          }
        />
      ))}
    </SettingsSection>
  );
}
