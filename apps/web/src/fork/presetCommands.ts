import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { createEnvironmentRpcCommand } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { CMDECK_WS_METHODS } from "@t3tools/contracts/fork";
import { useNavigate } from "@tanstack/react-router";
import * as Cause from "effect/Cause";
import { useGT } from "gt-react";
import {
  FlaskConicalIcon,
  ListChecksIcon,
  PlayIcon,
  SirenIcon,
  TrendingUpIcon,
} from "lucide-react";
import { createElement, useContext } from "react";

import { type CommandPaletteActionItem, ITEM_ICON_CLASS } from "../components/CommandPalette.logic";
import { PullRequestGlyph } from "../components/pullRequest/pullRequestIcons";
import { stackedThreadToast, toastManager } from "../components/ui/toast";
import { useWorkflowEnvironmentIds } from "../components/workflows/useWorkflowEnvironmentIds";
import { connectionAtomRuntime } from "../connection/runtime";
import { useAtomCommand } from "../state/use-atom-command";
import { usePrimaryEnvironmentId } from "../state/environments";
import { useEnvironmentQuery } from "../state/query";
import { workflowEnvironmentFor } from "./commands.logic";
import { presetStatus, reopenedPresetAtom } from "./presetUpdates";
import { reviewableUpdates } from "./presetUpdates.logic";
import { workflowStartOpenAtom } from "./workflowStartCommand";

const installPreset = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:cmdeck:workflow-preset-install",
  tag: CMDECK_WS_METHODS.workflowPresetInstall,
});

export const commandOrder = 20;

/** Rows that add a bundled workflow preset, for clients that may install one. */
export function useCommandItems(): ReadonlyArray<CommandPaletteActionItem> {
  const gt = useGT();
  const navigate = useNavigate();
  const registry = useContext(RegistryContext);
  const environmentId = workflowEnvironmentFor(
    usePrimaryEnvironmentId(),
    useWorkflowEnvironmentIds(),
  );
  const canInstall = useAtomValue(installPreset.permissionAtom(environmentId));
  const install = useAtomCommand(installPreset, { reportFailure: false });
  const status = useEnvironmentQuery(
    environmentId === null || !canInstall ? null : presetStatus({ environmentId, input: {} }),
  );
  if (environmentId === null || !canInstall) return [];
  // Kept presets stay reviewable here: the way back after "Keep mine".
  const updates = new Set(reviewableUpdates(status.data?.presets ?? []).map((preset) => preset.id));
  const presetRow = (
    target: EnvironmentId,
    preset: {
      readonly id: string;
      readonly title: string;
      readonly failure: string;
      readonly icon: typeof ListChecksIcon;
      readonly searchTerms: ReadonlyArray<string>;
    },
  ): CommandPaletteActionItem =>
    updates.has(preset.id)
      ? {
          // The workflows page shows the diff and asks before anything is replaced.
          kind: "action",
          value: `action:cmdeck:${preset.id}:update`,
          searchTerms: [...preset.searchTerms, "workflow", "preset", "update"],
          title: gt`Review the update to ${{ name: `${preset.id}.ts` }}`,
          icon: createElement(preset.icon, { className: ITEM_ICON_CLASS }),
          run: async () => {
            registry.set(reopenedPresetAtom, preset.id);
            await navigate({ to: "/workflows", search: { env: target } });
          },
        }
      : {
          kind: "action",
          value: `action:cmdeck:${preset.id}`,
          searchTerms: [...preset.searchTerms, "workflow", "preset"],
          title: preset.title,
          icon: createElement(preset.icon, { className: ITEM_ICON_CLASS }),
          run: async () => {
            const result = await install({ environmentId: target, input: { id: preset.id } });
            if (result._tag === "Failure") {
              const error = Cause.squash(result.cause);
              toastManager.add(
                stackedThreadToast({
                  type: "error",
                  title: preset.failure,
                  description: error instanceof Error ? error.message : String(error),
                }),
              );
              return;
            }
            await navigate({
              to: "/workflows",
              search: { env: target, file: `${preset.id}.ts` },
            });
          },
        };
  return [
    {
      // Starting and installing both need full access, so one gate covers both.
      kind: "action",
      value: "action:cmdeck:workflow-start",
      searchTerms: ["start workflow", "run workflow", "workflow", "start", "run"],
      title: gt`Start a workflow run`,
      icon: createElement(PlayIcon, { className: ITEM_ICON_CLASS }),
      run: async () => {
        registry.set(workflowStartOpenAtom, true);
        await navigate({ to: "/workflows", search: { env: environmentId } });
      },
    },
    presetRow(environmentId, {
      id: "task-runner",
      title: gt`Add the Task Runner workflow`,
      failure: gt`Could not add the Task Runner`,
      icon: ListChecksIcon,
      searchTerms: ["task runner", "spec builder", "spec", "plan", "tasks"],
    }),
    presetRow(environmentId, {
      id: "research-lab",
      title: gt`Add the Research Lab workflow`,
      failure: gt`Could not add the Research Lab`,
      icon: FlaskConicalIcon,
      searchTerms: ["research lab", "research", "investigate", "report", "questions"],
    }),
    presetRow(environmentId, {
      id: "code-review",
      title: gt`Add the Code Review workflow`,
      failure: gt`Could not add the Code Review workflow`,
      icon: PullRequestGlyph.pullRequest,
      searchTerms: ["code review", "review", "pull request", "sage", "risk"],
    }),
    presetRow(environmentId, {
      id: "auto-improvement",
      title: gt`Add the Auto-Improvement workflow`,
      failure: gt`Could not add the Auto-Improvement workflow`,
      icon: TrendingUpIcon,
      searchTerms: [
        "auto improvement",
        "improve",
        "metric",
        "benchmark",
        "optimize",
        "autoresearch",
      ],
    }),
    presetRow(environmentId, {
      id: "ops-mission-control",
      title: gt`Add the Ops Mission Control workflow`,
      failure: gt`Could not add the Ops Mission Control workflow`,
      icon: SirenIcon,
      searchTerms: ["ops mission control", "incident", "alert", "on call", "webhook", "monitoring"],
    }),
  ];
}
