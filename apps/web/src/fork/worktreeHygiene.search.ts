import { msg } from "gt-react";

import type { SettingsSearchItem } from "../components/settings/settingsSearch";

export const searchOrder = 42;

export const items = [
  {
    id: "worktree-auto-archive",
    title: msg("Archive merged worktree threads"),
    to: "/settings/worktrees",
    searchTerms: [msg("worktree archive merged pull request clean pushed cleanup after merge")],
  },
] as const satisfies ReadonlyArray<SettingsSearchItem>;
