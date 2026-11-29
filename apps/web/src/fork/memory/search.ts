import { msg } from "gt-react";

import type { SettingsSearchItem } from "../../components/settings/settingsSearch";

export const searchOrder = 20;

export const items = [
  {
    id: "memory",
    title: msg("Memory", { $context: "what CMDeck remembers for agents" }),
    to: "/settings/memory",
    searchTerms: [msg("remember incognito temporary proposals rules facts revisions")],
  },
  {
    id: "memory-forgotten-threads",
    title: msg("Forgotten threads"),
    to: "/settings/memory",
    searchTerms: [msg("forget thread delete memory block learning secret")],
  },
] as const satisfies ReadonlyArray<SettingsSearchItem>;
