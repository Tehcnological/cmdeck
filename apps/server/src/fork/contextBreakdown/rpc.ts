import {
  CMDECK_WS_METHODS,
  ContextBreakdownError,
  type ForkRpcModuleHandlers,
} from "@t3tools/contracts/fork";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import { ContextBreakdown } from "./ContextBreakdown.ts";

export const handlers = Effect.gen(function* () {
  const breakdown = yield* Effect.serviceOption(ContextBreakdown);
  return {
    [CMDECK_WS_METHODS.contextBreakdownGet]: (input) =>
      Option.isSome(breakdown)
        ? breakdown.value.get(input.threadId)
        : Effect.fail(new ContextBreakdownError({})),
  } satisfies ForkRpcModuleHandlers<"contextBreakdown">;
});
