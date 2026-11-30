import { msg } from "gt-react";

import type { SettingsSearchItem } from "../../components/settings/settingsSearch";

export const searchOrder = 69;

export const items = [
  {
    id: "local-models",
    title: msg("Local models"),
    to: "/settings/inference",
    searchTerms: [msg("local models on off gpu vram free unload lm studio ollama")],
  },
] as const satisfies ReadonlyArray<SettingsSearchItem>;
