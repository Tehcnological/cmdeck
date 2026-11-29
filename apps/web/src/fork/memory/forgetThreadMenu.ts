import { msg } from "gt-react";

import type { MessageResolver } from "../../i18n/messages";

/** The thread menu's entry: it opens the thread's memory panel, where the forget dialog runs. */
export const forgetMemoryMenuItem = (resolve: MessageResolver) => ({
  id: "forget-memory" as const,
  label: resolve(msg("Forget memories from this thread…")),
  icon: "trash",
});
