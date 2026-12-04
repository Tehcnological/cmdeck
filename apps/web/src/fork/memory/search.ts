import { msg } from "gt-react";

import type { SettingsSearchItem } from "../../components/settings/settingsSearch";

export const searchOrder = 20;

export const items = [
  {
    id: "memory",
    title: msg({ context: "what CMDeck remembers for agents" })`Memory`,
    to: "/settings/memory",
    searchTerms: [msg("remember incognito temporary proposals rules facts revisions")],
  },
  {
    id: "memory-forgotten-threads",
    title: msg("Forgotten threads"),
    to: "/settings/memory",
    searchTerms: [msg("forget thread delete memory block learning secret")],
  },
  {
    id: "memory-decision-consents",
    title: msg({ context: "settings section" })`Decision consents`,
    to: "/settings/memory",
    targetId: "memory-decision-consents",
    searchTerms: [msg("decision model consent local remote routing scheduled task wake risk")],
  },
] as const satisfies ReadonlyArray<SettingsSearchItem>;
