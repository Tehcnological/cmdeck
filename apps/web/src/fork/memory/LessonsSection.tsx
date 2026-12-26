import { useAtomValue } from "@effect/atom-react";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { CMDECK_WS_METHODS } from "@t3tools/contracts/fork";
import { useGT } from "gt-react";

import { SettingsRow, SettingsSection } from "../../components/settings/settingsLayout";
import { connectionAtomRuntime } from "../../connection/runtime";
import { useProjects } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { DecisionChoiceSelect } from "./DecisionChoiceSelect";
import { DecisionModelRow } from "./DecisionModelRow";
import { type LessonChoice, lessonChoice, lessonProjects, lessonsModelNote } from "./lessons.logic";

export const decisionsStatus = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:cmdeck:decisions-status",
  tag: CMDECK_WS_METHODS.decisionsStatus,
  staleTimeMs: 0,
});

const setLessonsProject = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:cmdeck:lessons-set-project",
  tag: CMDECK_WS_METHODS.lessonsSetProject,
});

/** Settings > Memory (WI-2.07): which projects' chats the decision model may learn lessons from. */
export function LessonsSection({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const query = useEnvironmentQuery(decisionsStatus({ environmentId, input: {} }));
  const canWrite = useAtomValue(setLessonsProject.permissionAtom(environmentId));
  const setProject = useAtomCommand(setLessonsProject);
  const projects = lessonProjects(useProjects(), environmentId);
  const note = lessonsModelNote(query.data);
  const labels = {
    off: gt({ context: "lessons for a project" })`Off`,
    local: gt`Local model only`,
    remote: gt`Any model`,
  } satisfies Record<LessonChoice, string>;

  return (
    <SettingsSection id="memory-lessons" title={gt({ context: "settings section" })`Lessons`}>
      <DecisionModelRow environmentId={environmentId} onChanged={query.refresh} />
      <SettingsRow
        title={gt`Learn from chats`}
        description={
          note === "none"
            ? gt`No decision model is set, so no chat is read. Choose one above.`
            : note === "remote"
              ? gt`The decision model is not on this machine or network, so projects set to local only are not read.`
              : gt`Now and then the decision model reads what you and the agent wrote in a project that is on here, never tool output, and proposes what you taught as facts below. With a local model every project is on unless you turn it off. Nothing is used until you accept it.`
        }
      />
      {projects.map((project) => {
        const choice = lessonChoice(query.data, project.id);
        return (
          <SettingsRow
            key={project.id}
            title={project.title}
            control={
              <DecisionChoiceSelect
                value={choice}
                labels={labels}
                ariaLabel={gt`Lessons for ${{ project: project.title }}`}
                disabled={!canWrite || query.data === null}
                onChange={(next) =>
                  void setProject({
                    environmentId,
                    input: { projectId: project.id, source: next === "off" ? null : next },
                  }).then(query.refresh)
                }
              />
            }
          />
        );
      })}
    </SettingsSection>
  );
}
