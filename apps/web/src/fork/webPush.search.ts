import { msg } from "gt-react";

import type { SettingsSearchItem } from "../components/settings/settingsSearch";

export const searchOrder = 39;

export const items = [
  {
    id: "web-push",
    title: msg("Web Push"),
    to: "/settings/general",
    searchTerms: [msg("web push notifications phone pwa subscribe device alerts")],
  },
] as const satisfies ReadonlyArray<SettingsSearchItem>;
