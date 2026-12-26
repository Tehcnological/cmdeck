import type { LoopPause } from "@t3tools/contracts/fork";
import { mSource, msg, part, plural } from "gt-react";

import type { MessageResolver } from "../../i18n/messages";

/** Why the run was stopped, in the user's language. */
export function loopPauseReason(pause: LoopPause, resolve: MessageResolver = mSource): string {
  const tool = pause.tool ?? "tool";
  const count = pause.repetitions;
  switch (pause.pattern) {
    case "action_observation":
      return resolve(
        msg`The same ${{ tool }} call returned the same result ${plural(
          { count },
          { one: part`${{ count }} time`, other: part`${{ count }} times` },
        )} in a row.`,
      );
    case "action_error":
      return resolve(
        msg`The same ${{ tool }} call failed ${plural(
          { count },
          { one: part`${{ count }} time`, other: part`${{ count }} times` },
        )} in a row.`,
      );
    case "monologue":
      return resolve(
        msg`The agent sent ${plural(
          { count },
          { one: part`${{ count }} message`, other: part`${{ count }} messages` },
        )} in a row without doing anything.`,
      );
    case "alternating":
      return resolve(msg("The agent kept alternating between the same two calls and results."));
    case "context_window":
      return resolve(
        msg`The context was compacted ${plural(
          { count },
          { one: part`${{ count }} time`, other: part`${{ count }} times` },
        )} in a row.`,
      );
  }
}
