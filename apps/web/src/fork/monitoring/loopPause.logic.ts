import type { LoopPause } from "@t3tools/contracts";
import { msg } from "gt-react";

import { m, type MessageResolver } from "../../i18n/messages";

/** Why the run was stopped, in the user's language. */
export function loopPauseReason(pause: LoopPause, resolve: MessageResolver = m): string {
  const values = { tool: pause.tool ?? "tool", count: pause.repetitions };
  switch (pause.pattern) {
    case "action_observation":
      return resolve(
        msg(
          "The same {tool} call returned the same result {count, plural, one {{count} time} other {{count} times}} in a row.",
          values,
        ),
      );
    case "action_error":
      return resolve(
        msg(
          "The same {tool} call failed {count, plural, one {{count} time} other {{count} times}} in a row.",
          values,
        ),
      );
    case "monologue":
      return resolve(
        msg(
          "The agent sent {count, plural, one {{count} message} other {{count} messages}} in a row without doing anything.",
          values,
        ),
      );
    case "alternating":
      return resolve(msg("The agent kept alternating between the same two calls and results."));
    case "context_window":
      return resolve(
        msg(
          "The context was compacted {count, plural, one {{count} time} other {{count} times}} in a row.",
          values,
        ),
      );
  }
}
