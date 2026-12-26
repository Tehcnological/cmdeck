import { CMDECK_WS_METHODS, type ForkRpcModuleHandlers } from "@t3tools/contracts/fork";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import { BackgroundModels } from "./BackgroundModels.ts";

export const handlers = Effect.gen(function* () {
  const backgroundModels = yield* Effect.serviceOption(BackgroundModels);
  return {
    [CMDECK_WS_METHODS.backgroundModelsNotices]: () =>
      Option.isSome(backgroundModels)
        ? backgroundModels.value.notices.pipe(Effect.map((notices) => ({ notices })))
        : Effect.succeed({ notices: [] }),
    [CMDECK_WS_METHODS.backgroundModelsDismiss]: (key) =>
      Option.isSome(backgroundModels) ? backgroundModels.value.dismiss(key) : Effect.void,
  } satisfies ForkRpcModuleHandlers<"backgroundModels">;
});
