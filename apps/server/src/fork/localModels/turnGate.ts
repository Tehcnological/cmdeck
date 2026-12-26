import {
  isLocalProviderInstance,
  type ProviderInstanceId,
} from "@t3tools/contracts/providerInstance";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import type * as ServerSettings from "../../serverSettings.ts";

const LOCAL_MODELS_OFF_TURN =
  "Local models are off, so this thread's local model takes no turn. Turn local models on in the composer, in Settings, Inference, or with local_models_set, then send again.";

/**
 * The server's side of the composer's send block: while local models are off, a turn on a local
 * instance fails before it reaches the model. Returns whether it refused the turn.
 */
export const refuseLocalTurn = Effect.fn("LocalModels.refuseLocalTurn")(function* <E>(
  serverSettings: ServerSettings.ServerSettingsService["Service"],
  instanceId: ProviderInstanceId,
  settleStartFailure: (failed: {
    readonly signal: string;
    readonly title: string;
    readonly error: Error;
    readonly message: string;
  }) => Effect.Effect<void, E>,
) {
  const settings = yield* serverSettings.getSettings.pipe(Effect.option);
  if (
    Option.isNone(settings) ||
    settings.value.cmdeck?.localModelsOff !== true ||
    !isLocalProviderInstance(
      settings.value.providerInstances[instanceId],
      settings.value.inferenceServers,
    )
  ) {
    return false;
  }
  yield* settleStartFailure({
    signal: "local-models-off",
    title: "Local models are off",
    error: new Error(LOCAL_MODELS_OFF_TURN),
    message: LOCAL_MODELS_OFF_TURN,
  });
  return true;
});
