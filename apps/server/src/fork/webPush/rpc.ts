import {
  CMDECK_WS_METHODS,
  type ForkRpcModuleHandlers,
  WebPushError,
} from "@t3tools/contracts/fork";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import { WebPush } from "./WebPush.ts";

export const handlers = Effect.gen(function* () {
  const webPush = yield* Effect.serviceOption(WebPush);
  const unavailable = Effect.fail(new WebPushError({}));
  return {
    [CMDECK_WS_METHODS.webPushStatus]: () =>
      Option.isSome(webPush) ? webPush.value.status : unavailable,
    [CMDECK_WS_METHODS.webPushSetEnabled]: (input) =>
      Option.isSome(webPush) ? webPush.value.setEnabled(input.enabled) : unavailable,
  } satisfies ForkRpcModuleHandlers<"webPush">;
});
