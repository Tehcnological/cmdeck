import {
  CMDECK_WS_METHODS,
  type ForkRpcModuleHandlers,
  TailscaleServeCheckError,
} from "@t3tools/contracts/fork";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import { TailscaleServeCheck } from "./TailscaleServeCheck.ts";

export const handlers = Effect.gen(function* () {
  const check = yield* Effect.serviceOption(TailscaleServeCheck);
  const unavailable = Effect.fail(
    new TailscaleServeCheckError({ detail: "Tailscale Serve checks are not available here." }),
  );
  return {
    [CMDECK_WS_METHODS.tailscaleServeCheckStatus]: () =>
      Option.isSome(check) ? check.value.status() : unavailable,
    [CMDECK_WS_METHODS.tailscaleServeCheckFix]: () =>
      Option.isSome(check) ? check.value.fix() : unavailable,
    [CMDECK_WS_METHODS.tailscaleServeCheckRemove]: () =>
      Option.isSome(check) ? check.value.remove() : unavailable,
  } satisfies ForkRpcModuleHandlers<"tailscaleServeCheck">;
});
