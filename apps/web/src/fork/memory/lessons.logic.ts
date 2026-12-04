import {
  type DecisionConsentSource,
  type DecisionPoint,
  type DecisionsStatus,
  type EnvironmentId,
  type OrchestrationProjectShell,
  type ProjectId,
  resolveDecisionConsent,
} from "@t3tools/contracts";

/** What a project's lessons select shows: off, or the consent that opted it in. */
export type LessonChoice = "off" | DecisionConsentSource;

export const LESSON_CHOICES: ReadonlyArray<LessonChoice> = ["off", "local", "remote"];

/**
 * `point` is `lessons` or `skillProposals`, which opt projects in the same way. With no choice of
 * its own a project shows the server's default: Local model only while the decision model is local.
 */
export const lessonChoice = (
  status: DecisionsStatus | null,
  projectId: ProjectId,
  point: Extract<DecisionPoint, "lessons" | "skillProposals"> = "lessons",
): LessonChoice => {
  if (status === null) return "off";
  const optedOut = status.optOuts?.some(
    (optOut) => optOut.point === point && optOut.projectId === projectId,
  );
  const explicit = optedOut
    ? "off"
    : status.consents.find((consent) => consent.point === point && consent.projectId === projectId)
        ?.source;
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
