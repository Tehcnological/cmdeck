import { WORKFLOW_NEEDS_APPROVAL } from "@t3tools/contracts/fork";
import type { WorkflowDefinitionProblem } from "@t3tools/contracts/workflow";

/**
 * How many files wait for approval: every file Review lists (workflow files and the helpers they
 * import, a draft's too) once that list is read, else the workflow files the definitions flag.
 */
export function awaitingApproval(
  files: ReadonlyArray<{ readonly problems: ReadonlyArray<WorkflowDefinitionProblem> }>,
  pending: ReadonlyArray<unknown> | null,
): number {
  return (
    pending?.length ??
    files.filter((file) =>
      file.problems.some((problem) => problem.message === WORKFLOW_NEEDS_APPROVAL),
    ).length
  );
}
