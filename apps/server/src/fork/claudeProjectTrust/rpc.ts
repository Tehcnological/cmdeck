import { CMDECK_WS_METHODS, type ForkRpcModuleHandlers } from "@t3tools/contracts/fork";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

import { ClaudeProjectTrust } from "../../provider/ClaudeProjectTrust.ts";

export const handlers = Effect.gen(function* () {
  const trust = yield* Effect.serviceOption(ClaudeProjectTrust);
  return {
    [CMDECK_WS_METHODS.claudeProjectTrustChanges]: () =>
      Option.isSome(trust) ? Stream.unwrap(trust.value.changes) : Stream.empty,
  } satisfies ForkRpcModuleHandlers<"claudeProjectTrust">;
});
