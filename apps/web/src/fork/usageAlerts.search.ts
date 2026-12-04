import { msg } from "gt-react";

import type { SettingsSearchItem } from "../components/settings/settingsSearch";

export const searchOrder = 30;

export const items = [
  {
    id: "usage-alerts",
    title: msg("Alert thresholds"),
    to: "/settings/providers",
    searchTerms: [msg("usage limit quota percent threshold notify notification channel warning")],
  },
  {
    id: "usage-price-download",
    title: msg("Download model prices"),
    to: "/settings/providers",
    searchTerms: [msg("usage cost price prices litellm github download network offline")],
  },
  {
    id: "usage-history-retention",
    title: msg("Usage history retention"),
    to: "/settings/providers",
    searchTerms: [msg("usage history retention days keep forever unlimited claude cleanup")],
  },
] as const satisfies ReadonlyArray<SettingsSearchItem>;
