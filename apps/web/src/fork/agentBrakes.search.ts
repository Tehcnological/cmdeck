import { msg } from "gt-react";

import type { SettingsSearchItem } from "../components/settings/settingsSearch";

export const searchOrder = 41;

export const items = [
  {
    id: "agent-brakes-hops",
    title: msg("Delegation depth limit"),
    to: "/settings/threads",
    searchTerms: [msg("agent brakes hops depth chain delegate spawn recursion limit linked")],
  },
  {
    id: "agent-brakes-chain-messages",
    title: msg("Messages per chain"),
    to: "/settings/threads",
    searchTerms: [msg("agent brakes cross thread coordination message budget cycle loop limit")],
  },
  {
    id: "agent-brakes-chain-spawns",
    title: msg("Spawns per chain"),
    to: "/settings/threads",
    searchTerms: [msg("agent brakes per task spawn budget delegation chain limit")],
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
