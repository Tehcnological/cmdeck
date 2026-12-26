import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { canCreateProjectInEnvironment } from "@t3tools/client-runtime/operations/projects";
import {
  findProjectByPath,
  inferProjectTitleFromPath,
  isExplicitRelativeProjectPath,
  isUnsupportedWindowsProjectPath,
  resolveProjectPathForDispatch,
} from "@t3tools/client-runtime/state/projects";
import {
  isAtomCommandInterrupted,
  settlePromise,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { getLatestThreadForProject } from "@t3tools/client-runtime/state/thread-sort";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedProjectRef } from "@t3tools/contracts/environment";
import type { Project } from "@t3tools/contracts/project";
import { useNavigate } from "@tanstack/react-router";
import { msg, mSource, useMessages } from "gt-react";

import { stackedThreadToast, toastManager } from "../components/ui/toast";
import type { MessageResolver } from "../i18n/messages";
import { newProjectId } from "../lib/utils";
import { useProjects, useVisibleThreadShells } from "../state/entities";
import { useEnvironments } from "../state/environments";
import { projectEnvironment } from "../state/projects";
import { readEnvironmentScope } from "../state/session";
import { useAtomCommand } from "../state/use-atom-command";
import { useOrchestrationCommand } from "../state/use-orchestration-command";
import { buildThreadRouteParams } from "../threadRoutes";
import { useNewThreadHandler } from "./useHandleNewThread";
import { reportProjectFailure } from "./useProjectGroupUpdate";
import { useClientSettings } from "./useSettings";

export interface AddProjectAtPathInput {
  readonly environmentId: EnvironmentId;
  readonly rawCwd: string;
  readonly platform: string;
  readonly currentProjectCwd: string | null;
}

/** How a caller opens the project instead of the default thread navigation. */
export interface AddProjectOpeners {
  /** Opens a project that already has the folder; false falls back to the default. */
  readonly existing: (project: EnvironmentProject) => Promise<boolean>;
  readonly created: (projectRef: ScopedProjectRef, created: Project) => Promise<void>;
  /** Starts the new thread in a project that already has the folder, such as in a draft's group. */
  readonly newThread?: (projectRef: ScopedProjectRef) => Promise<unknown>;
}

export type AddProjectPathResolution =
  | { readonly kind: "path"; readonly cwd: string }
  | { readonly kind: "empty" }
  | { readonly kind: "invalid"; readonly message: string };

export function resolveAddProjectPath(
  input: Pick<AddProjectAtPathInput, "rawCwd" | "platform" | "currentProjectCwd">,
  m: MessageResolver = mSource,
): AddProjectPathResolution {
  const trimmed = input.rawCwd.trim();
  if (isUnsupportedWindowsProjectPath(trimmed, input.platform)) {
    return {
      kind: "invalid",
      message: m(msg("Windows-style paths are only supported on Windows.")),
    };
  }
  if (isExplicitRelativeProjectPath(trimmed) && !input.currentProjectCwd) {
    return { kind: "invalid", message: m(msg("Relative paths require an active project.")) };
  }
  const cwd = resolveProjectPathForDispatch(input.rawCwd, input.currentProjectCwd, input.platform);
  return cwd.length === 0 ? { kind: "empty" } : { kind: "path", cwd };
}

function toastError(title: string, description: string) {
  toastManager.add(stackedThreadToast({ type: "error", title, description }));
}

function errorDescription(error: unknown, m: MessageResolver) {
  return error instanceof Error ? error.message : m(msg("An error occurred."));
}

/**
 * Adds the folder at a path as a project, or reopens the project already there,
 * then opens a thread in it. Resolves true once the user has landed somewhere.
 */
export function useAddProjectAtPath() {
  const m = useMessages();
  const navigate = useNavigate();
  const { environments } = useEnvironments();
  const projects = useProjects();
  const threads = useVisibleThreadShells();
  const sortOrder = useClientSettings((settings) => settings.sidebarThreadSortOrder);
  const handleNewThread = useNewThreadHandler();
  const createProject = useAtomCommand(projectEnvironment.create, { reportFailure: false });
  const updateProject = useOrchestrationCommand(projectEnvironment.update, {
    label: "project unarchive",
  });

  return async (input: AddProjectAtPathInput, openers?: AddProjectOpeners): Promise<boolean> => {
    const environment = environments.find(
      (candidate) => candidate.environmentId === input.environmentId,
    );
    if (!canCreateProjectInEnvironment(environment?.connection.phase)) {
      toastError(
        "Environment unavailable",
        `${environment?.label ?? "The selected environment"} is not connected.`,
      );
      return false;
    }

    const resolution = resolveAddProjectPath(input, m);
    if (resolution.kind === "invalid") {
      toastError("Failed to add project", resolution.message);
      return false;
    }
    if (resolution.kind === "empty") return false;
    const { cwd } = resolution;

    const existing = findProjectByPath(
      projects.filter((project) => project.environmentId === input.environmentId),
      cwd,
    );
    if (existing) {
      // Adding an archived project's folder again brings the project back.
      if (existing.archivedAt != null) {
        void updateProject({
          environmentId: existing.environmentId,
          input: { projectId: existing.id, archived: false },
        }).then((result) => reportProjectFailure(m(msg("Failed to unarchive project")), result, m));
      }
      if (openers && (await openers.existing(existing))) return true;
      const latestThread = getLatestThreadForProject(
        threads.filter((thread) => thread.environmentId === existing.environmentId),
        existing.id,
        sortOrder,
      );
      if (latestThread && latestThread.settledOverride !== "settled") {
        await navigate({
          to: "/$environmentId/$threadId",
          params: buildThreadRouteParams(
            scopeThreadRef(latestThread.environmentId, latestThread.id),
          ),
        });
        return true;
      }
      const navigationResult = await settlePromise(() =>
        (openers?.newThread ?? handleNewThread)(
          scopeProjectRef(existing.environmentId, existing.id),
        ),
      );
      if (navigationResult._tag === "Failure") {
        toastError(
          "Failed to open project",
          errorDescription(squashAtomCommandFailure(navigationResult), m),
        );
        return false;
      }
      return true;
    }

    if (!readEnvironmentScope(input.environmentId, AuthOrchestrationOperateScope)) {
      toastError("Cannot add project", "This connection cannot add projects.");
      return false;
    }
    const projectId = newProjectId();
    const createResult = await createProject({
      environmentId: input.environmentId,
      input: {
        projectId,
        title: inferProjectTitleFromPath(cwd),
        workspaceRoot: cwd,
        createWorkspaceRootIfMissing: true,
        defaultModelSelection: null,
      },
    });
    if (createResult._tag === "Failure") {
      if (!isAtomCommandInterrupted(createResult)) {
        toastError(
          "Failed to add project",
          errorDescription(squashAtomCommandFailure(createResult), m),
        );
      }
      return false;
    }

    const projectRef = scopeProjectRef(input.environmentId, projectId);
    const navigationResult = await settlePromise(async () => {
      await (openers
        ? openers.created(projectRef, createResult.value)
        : handleNewThread(projectRef));
    });
    if (navigationResult._tag === "Failure") {
      toastError(
        "Failed to add project",
        errorDescription(squashAtomCommandFailure(navigationResult), m),
      );
      return false;
    }
    return true;
  };
}
