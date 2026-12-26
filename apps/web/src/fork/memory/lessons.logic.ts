import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  type DecisionChoice,
  type DecisionConsentSource,
  type DecisionPoint,
  type DecisionsStatus,
  resolveDecisionConsent,
} from "@t3tools/contracts/fork";
import type { OrchestrationProjectShell } from "@t3tools/contracts/orchestrationProject";

/** What a project's lessons select shows: off, or the consent that opted it in. */
export type LessonChoice = "off" | DecisionConsentSource;

export const LESSON_CHOICES: ReadonlyArray<LessonChoice> = ["off", "local", "remote"];

/** Points with only a for-every-project or per-project consent; lessons and skill proposals have their own sections. */
export const CONSENT_POINTS = [
  "modelRouting",
  "memoryNarrowing",
  "wakeSuppression",
  "riskAnnotation",
] as const satisfies ReadonlyArray<DecisionPoint>;

/** A remote consent always names one project, so every project can only get Local. */
export const ALL_PROJECTS_CHOICES: ReadonlyArray<LessonChoice> = ["off", "local"];

const ownChoice = (
  status: DecisionsStatus,
  point: DecisionPoint,
  projectId: ProjectId | null,
): DecisionChoice | undefined =>
  status.optOuts?.some((optOut) => optOut.point === point && optOut.projectId === projectId)
    ? "off"
    : status.consents.find((consent) => consent.point === point && consent.projectId === projectId)
        ?.source;

/** Whether a project (or, with null, every project) has a choice of its own to withdraw. */
export const hasOwnChoice = (
  status: DecisionsStatus | null,
  point: DecisionPoint,
  projectId: ProjectId | null,
): boolean => status !== null && ownChoice(status, point, projectId) !== undefined;

/**
 * What a project's select shows for `point` (null: the every-project choice), as the server
 * resolves it: the project's own choice, `off` included, else the one for every project, else the
 * point's default (Local model only for lessons and skill proposals while the model is local).
 */
export const lessonChoice = (
  status: DecisionsStatus | null,
  projectId: ProjectId | null,
  point: DecisionPoint = "lessons",
): LessonChoice => {
  if (status === null) return "off";
  const explicit = ownChoice(status, point, projectId) ?? ownChoice(status, point, null);
  // A server without `optOuts` predates the local default.
  const modelLocal = status.optOuts !== undefined && status.model?.local === true;
  return resolveDecisionConsent(point, explicit, modelLocal) ?? "off";
};

/** Why an opted-in project may still not be read: no decision model, or one off this network. */
export const lessonsModelNote = (status: DecisionsStatus | null): "none" | "remote" | null =>
  status === null ? null : status.model === null ? "none" : status.model.local ? null : "remote";

/** This environment's projects, scratch ones aside, by title. */
export const lessonProjects = <
  P extends Pick<OrchestrationProjectShell, "id" | "title"> & {
    readonly environmentId: EnvironmentId;
    readonly isScratch?: true;
  },
>(
  projects: ReadonlyArray<P>,
  environmentId: EnvironmentId,
): ReadonlyArray<P> =>
  projects
    .filter((project) => project.environmentId === environmentId && project.isScratch !== true)
    .toSorted((left, right) => left.title.localeCompare(right.title));
