import type { LocalModelsSetResult } from "@t3tools/contracts/fork";
import type { ServerSettingsError } from "@t3tools/contracts/settings";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Semaphore from "effect/Semaphore";

import * as ServerSettings from "../../serverSettings.ts";
import { BackgroundModels } from "../backgroundModels/BackgroundModels.ts";
import { LocalEngineManager } from "../localEngines/LocalEngineManager.ts";

/**
 * The environment's local models switch. Off frees the GPU: CMDeck sends nothing of its own
 * to a local model (BackgroundModels, Decisions and memory embeddings read the setting) and unloads
 * the models it loaded or used. On needs nothing: engines load a model again on its first request.
 */
export class LocalModels extends Context.Service<
  LocalModels,
  {
    readonly setEnabled: (
      enabled: boolean,
    ) => Effect.Effect<LocalModelsSetResult, ServerSettingsError>;
  }
>()("t3/fork/localModels/LocalModels") {}

export const make = Effect.gen(function* () {
  const settings = yield* ServerSettings.ServerSettingsService;
  const engines = yield* Effect.serviceOption(LocalEngineManager);
  const backgroundModels = yield* Effect.serviceOption(BackgroundModels);
  // One switch change at a time: an on must not finish while an earlier off is still unloading.
  const transitions = yield* Semaphore.make(1);

  const setEnabled = Effect.fn("LocalModels.setEnabled")(function* (enabled: boolean) {
    yield* settings.updateSettings({ cmdeck: { localModelsOff: !enabled } });
    if (enabled || Option.isNone(engines)) return { enabled, unloaded: [] };
    const used = Option.isSome(backgroundModels)
      ? yield* backgroundModels.value.usedLocalModels
      : [];
    return { enabled, unloaded: yield* engines.value.unloadOwn(used) };
  }, transitions.withPermits(1));

  return LocalModels.of({ setEnabled });
});

export const layer = Layer.effect(LocalModels, make);
