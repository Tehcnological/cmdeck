import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts";
import { useGT } from "gt-react";

import { SettingsRow, SettingsSection } from "../components/settings/settingsLayout";
import { useSettingsScope } from "../components/settings/SettingsScopeContext";
import { useSearchableSetting } from "../components/settings/settingsSearch";
import { Switch } from "../components/ui/switch";
import { useEnvironmentSettings, useUpdateEnvironmentSettings } from "../hooks/useSettings";
import { serverEnvironment } from "../state/server";

/** Settings > Worktrees: archive a worktree thread once its pull request merges (WI-4.12). */
export function WorktreeHygieneSection() {
  const { environment } = useSettingsScope();
  return environment === null ? null : (
    <AutoArchiveToggle key={environment.environmentId} environmentId={environment.environmentId} />
  );
}

function AutoArchiveToggle({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const searchableSetting = useSearchableSetting();
  const enabled = useEnvironmentSettings(
    environmentId,
    (settings) => settings.cmdeck.autoArchiveMergedWorktrees,
  );
  const canWrite = useAtomValue(serverEnvironment.updateSettings.permissionAtom(environmentId));
  const updateSettings = useUpdateEnvironmentSettings(environmentId);

  return (
    <SettingsSection id="worktree-auto-archive" title={gt("After merge")}>
      <SettingsRow
        serverScoped
        {...searchableSetting("worktree-auto-archive")}
        title={gt("Archive merged worktree threads")}
        description={gt(
          "When a thread's pull request merges, archive the thread if its worktree has no uncommitted or untracked changes and every commit is pushed. Otherwise the thread says why it was kept. Unarchive it to pick up where you left off.",
        )}
        control={
          <Switch
            checked={enabled}
            disabled={!canWrite}
            aria-label={gt("Archive merged worktree threads")}
            onCheckedChange={(autoArchiveMergedWorktrees) =>
              updateSettings({ cmdeck: { autoArchiveMergedWorktrees } })
            }
          />
        }
      />
    </SettingsSection>
  );
}

export const settingsSection = {
  page: "worktrees",
  order: 10,
  Component: WorktreeHygieneSection,
} as const;
