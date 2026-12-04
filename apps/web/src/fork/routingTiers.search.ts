import { msg } from "gt-react";

import type { SettingsSearchItem } from "../components/settings/settingsSearch";

export const searchOrder = 44;

const searchTerms = [msg("scheduled task model routing tier difficulty pin simple medium complex")];

export const items = [
  {
    id: "routing-tier-simple",
    title: msg("Simple tasks"),
    to: "/settings/scheduled-tasks",
    searchTerms,
  },
  {
    id: "routing-tier-medium",
    title: msg("Medium tasks"),
    to: "/settings/scheduled-tasks",
    searchTerms,
  },
  {
    id: "routing-tier-complex",
    title: msg("Complex tasks"),
    to: "/settings/scheduled-tasks",
    searchTerms,
  },
] as const satisfies ReadonlyArray<SettingsSearchItem>;
