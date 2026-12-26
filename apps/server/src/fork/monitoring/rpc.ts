import {
  CMDECK_WS_METHODS,
  type ForkRpcModuleHandlers,
  HeartbeatError,
  LoopPauseError,
} from "@t3tools/contracts/fork";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

import { Heartbeat } from "./Heartbeat.ts";
import { LoopGuard } from "./LoopGuard.ts";

export const handlers = Effect.gen(function* () {
  const heartbeat = yield* Effect.serviceOption(Heartbeat);
  const guard = yield* Effect.serviceOption(LoopGuard);
  const noGuard = Effect.fail(
    new LoopPauseError({ reason: "The loop detector is not available here." }),
  );
  return {
    [CMDECK_WS_METHODS.heartbeatStatus]: () =>
      Option.isSome(heartbeat)
        ? heartbeat.value.status
        : Effect.fail(new HeartbeatError({ reason: "The heartbeat is not available here." })),
    [CMDECK_WS_METHODS.loopPausesList]: () => (Option.isSome(guard) ? guard.value.list : noGuard),
    [CMDECK_WS_METHODS.loopPausesClear]: (input) =>
      Option.isSome(guard) ? guard.value.clear(input) : noGuard,
    [CMDECK_WS_METHODS.loopPausesChanges]: () =>
      Option.isSome(guard) ? Stream.unwrap(guard.value.changes) : Stream.empty,
  } satisfies ForkRpcModuleHandlers<"monitoring">;
});
