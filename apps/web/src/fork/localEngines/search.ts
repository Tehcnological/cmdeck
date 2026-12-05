import { msg } from "gt-react";

import type { SettingsSearchItem } from "../../components/settings/settingsSearch";

export const searchOrder = 70;

export const items = [
  {
    id: "local-engines",
    title: msg("Local engines"),
    to: "/settings/inference",
    searchTerms: [
      msg("lm studio ollama llama.cpp mlx unsloth studio start stop pull models local server"),
    ],
  },
] as const satisfies ReadonlyArray<SettingsSearchItem>;
