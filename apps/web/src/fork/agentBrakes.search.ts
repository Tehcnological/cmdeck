import { msg } from "gt-react";

import type { SettingsSearchItem } from "../components/settings/settingsSearch";

export const searchOrder = 41;

export const items = [
  {
    id: "agent-brakes-hops",
    title: msg("Hand-off limit"),
    to: "/settings/threads",
    searchTerms: [msg("agent brakes hops depth chain delegate send loop limit linked")],
  },
  {
    id: "agent-brakes-cooldown",
    title: msg("Wake cooldown"),
    to: "/settings/threads",
    searchTerms: [msg("agent brakes wake cooldown seconds ping pong reply loop")],
  },
  {
    id: "agent-brakes-spawns",
    title: msg("New threads per day"),
    to: "/settings/threads",
    searchTerms: [msg("agent brakes spawn budget daily threads delegated launch incognito")],
  },
] as const satisfies ReadonlyArray<SettingsSearchItem>;
