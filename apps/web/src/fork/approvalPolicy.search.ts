import { msg } from "gt-react";

import type { SettingsSearchItem } from "../components/settings/settingsSearch";

export const searchOrder = 43;

export const items = [
  {
    id: "approval-policy-paths",
    title: msg("Protected paths"),
    to: "/settings/threads",
    searchTerms: [msg("approval policy deny decline protected paths ssh aws credentials secrets")],
  },
  {
    id: "approval-policy-commands",
    title: msg("Denied commands"),
    to: "/settings/threads",
    searchTerms: [msg("approval policy deny decline commands regex regular expression ban")],
  },
  {
    id: "approval-policy-tools",
    title: msg("Denied tools"),
    to: "/settings/threads",
    searchTerms: [msg("approval policy deny decline tools mcp webfetch")],
  },
  {
    id: "approval-policy-workspace",
    title: msg("Writes outside the workspace"),
    to: "/settings/threads",
    searchTerms: [msg("approval policy deny decline writes file changes outside workspace folder")],
  },
] as const satisfies ReadonlyArray<SettingsSearchItem>;
