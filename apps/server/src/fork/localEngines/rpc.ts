import {
  CMDECK_WS_METHODS,
  type ForkRpcModuleHandlers,
  LocalEngineError,
} from "@t3tools/contracts/fork";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import { LocalEngineManager } from "./LocalEngineManager.ts";

export const handlers = Effect.gen(function* () {
  const engines = yield* Effect.serviceOption(LocalEngineManager);
  const none = Effect.fail(
    new LocalEngineError({ detail: "Local engines are not available on this server." }),
  );
  return {
    [CMDECK_WS_METHODS.localEnginesList]: () =>
      Option.isSome(engines) ? engines.value.list : none,
    [CMDECK_WS_METHODS.localEnginesControl]: (input) =>
      Option.isSome(engines) ? engines.value.control(input) : none,
    [CMDECK_WS_METHODS.localEnginesModel]: (input) =>
      Option.isSome(engines) ? engines.value.model(input) : none,
    [CMDECK_WS_METHODS.localEnginesSaveConfig]: (input) =>
      Option.isSome(engines) ? engines.value.saveConfig(input) : none,
  } satisfies ForkRpcModuleHandlers<"localEngines">;
});
