import { msg } from "gt-react";

import type { SettingsSearchItem } from "../components/settings/settingsSearch";

export const searchOrder = 38;

export const items = [
  {
    id: "cloudflare-access",
    title: msg("Cloudflare Access"),
    to: "/settings/general",
    searchTerms: [msg("cloudflare access tunnel jwt assertion zero trust sign in pwa phone")],
  },
] as const satisfies ReadonlyArray<SettingsSearchItem>;
