import { CMDECK_WS_METHODS, type ForkRpcModuleHandlers } from "@t3tools/contracts/fork";
import { ServerSettingsError } from "@t3tools/contracts/settings";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import { LocalModels } from "./LocalModels.ts";

export const handlers = Effect.gen(function* () {
  const localModels = yield* Effect.serviceOption(LocalModels);
  return {
    [CMDECK_WS_METHODS.localModelsSet]: ({ enabled }) =>
      Option.isSome(localModels)
        ? localModels.value.setEnabled(enabled)
        : Effect.fail(
            new ServerSettingsError({
              settingsPath: "cmdeck.localModelsOff",
              operation: "write-file",
            }),
          ),
  } satisfies ForkRpcModuleHandlers<"localModels">;
});
