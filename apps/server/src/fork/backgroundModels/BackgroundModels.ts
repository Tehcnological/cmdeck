import {
  type BackgroundModelNotice,
  type BackgroundModelNoticeKey,
  type ModelSelection,
  type ProviderInstanceId,
  type ServerProvider,
  TextGenerationError,
  textGeneratorForSelection,
} from "@t3tools/contracts";
import type { ProviderTextGeneration } from "@t3tools/provider-core/server/textGeneration";
import * as TextGenerationOperations from "@t3tools/provider-core/server/textGenerationOperations";
import * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import { FetchHttpClient, HttpClient } from "effect/http";

import * as SecretResolverLayer from "../../secrets/SecretResolver.ts";
import { requireSettingsSecret } from "../../secrets/settingsSecretValue.ts";
import * as ServerSettings from "../../serverSettings.ts";
import type * as TextGenerators from "../../textGeneration/TextGenerators.ts";
import {
  fallsBackToHarness,
  type LmStudioServer,
  lmStudioReasoningOptions,
  lmStudioRunner,
} from "./lmStudio.ts";
import { isLocalModelAddress } from "./localAddress.ts";
import {
  BACKGROUND_PROFILES,
  backgroundUseOf,
  hasReasoningChoice,
  withBackgroundReasoning,
} from "./profiles.ts";

/** Timeouts in a row, on one model, before Settings flags it as too slow. */
export const SLOW_MODEL_TIMEOUTS = 3;

interface Target {
  readonly instanceId: ProviderInstanceId;
  readonly model: string;
  readonly label: string;
}

export class BackgroundModels extends Context.Service<
  BackgroundModels,
  {
    /** Runs a background request on a local provider instance, tuned for its use. */
    readonly runLocal: <A>(
      operation: string,
      selection: ModelSelection,
      provider: ServerProvider,
      run: (
        selection: ModelSelection,
        service?: ProviderTextGeneration,
      ) => Effect.Effect<A, TextGenerationError>,
    ) => Effect.Effect<A, TextGenerationError>;
    /** A text generator's runner; on a local API, tuned for each request's use. */
    readonly tuneTextGenerator: (
      id: ProviderInstanceId,
      runner: TextGenerationOperations.Runner,
    ) => Effect.Effect<TextGenerationOperations.Runner>;
    /** Models CMDeck's own requests reached on a local instance since the server started. */
    readonly usedLocalModels: Effect.Effect<ReadonlyArray<string>>;
    /** Models that timed out on background writing repeatedly, in this environment only. */
    readonly notices: Effect.Effect<ReadonlyArray<BackgroundModelNotice>>;
    readonly dismiss: (key: BackgroundModelNoticeKey) => Effect.Effect<void>;
  }
>()("t3/fork/backgroundModels/BackgroundModels") {}

const keyOf = (target: Pick<Target, "instanceId" | "model">) =>
  `${target.instanceId}\u0000${target.model}`;

/** Pi and OpenCode name a gateway model `t3-<serverId>/<model>`; the server knows it by `<model>`. */
const servedModel = (model: string, serverId: string) =>
  model.startsWith(`t3-${serverId}/`) ? model.slice(`t3-${serverId}/`.length) : model;

/** While local models are off, a local instance takes no background request. */
export const localModelsOff = (
  settings: { readonly cmdeck: { readonly localModelsOff: boolean } },
  provider: Pick<ServerProvider, "inference"> | undefined,
): boolean => settings.cmdeck.localModelsOff && provider?.inference === "local";

const offError = (operation: string) =>
  new TextGenerationError({
    operation: operation as TextGenerationOperations.Operation,
    detail: "Local models are off. Turn them on in the composer or in Settings, Inference.",
  });

export const make = Effect.gen(function* () {
  const settingsService = yield* ServerSettings.ServerSettingsService;
  const secrets = yield* SecretResolver.SecretResolver;
  const http = yield* HttpClient.HttpClient;
  const slow = yield* Ref.make(new Map<string, BackgroundModelNotice>());
  const used = yield* Ref.make(new Set<string>());
  const markUsed = (model: string) =>
    Ref.update(used, (current) => new Set(current).add(model.replace(/^t3-[^/]+\//, "")));
  const isOff = settingsService.getSettings.pipe(
    Effect.map((settings) => settings.cmdeck.localModelsOff),
    Effect.orElseSucceed(() => false),
  );

  const apiKey = (value: Parameters<typeof requireSettingsSecret>[1]) =>
    requireSettingsSecret(secrets, value).pipe(Effect.orElseSucceed(() => undefined));

  /** The profile's timeout, and the slow-model count: a timeout adds one, a success clears it. */
  const tracked = <A, R>(
    operation: string,
    target: Target,
    effect: Effect.Effect<A, TextGenerationError, R>,
  ): Effect.Effect<A, TextGenerationError, R> => {
    const use = backgroundUseOf(operation);
    if (use === undefined) return effect;
    const timeout = BACKGROUND_PROFILES[use].timeout;
    const key = keyOf(target);
    return effect.pipe(
      Effect.timeoutOrElse({
        duration: timeout,
        orElse: () =>
          Ref.update(slow, (current) => {
            const next = new Map(current);
            const previous = current.get(key);
            next.set(key, {
              instanceId: target.instanceId,
              model: target.model,
              label: target.label,
              timeouts: (previous?.timeouts ?? 0) + 1,
            });
            return next;
          }).pipe(
            Effect.andThen(
              Effect.fail(
                new TextGenerationError({
                  operation: operation as TextGenerationOperations.Operation,
                  detail: `Timed out after ${Duration.format(Duration.fromInputUnsafe(timeout))}.`,
                }),
              ),
            ),
          ),
      }),
      Effect.tap(() =>
        Ref.update(slow, (current) => {
          if (!current.has(key)) return current;
          const next = new Map(current);
          next.delete(key);
          return next;
        }),
      ),
    );
  };

  const lmStudioService = (server: LmStudioServer, model: string) =>
    lmStudioReasoningOptions(server, model).pipe(
      Effect.provideService(HttpClient.HttpClient, http),
      Effect.map((allowed) =>
        allowed === undefined
          ? undefined
          : TextGenerationOperations.fromRunner(
              server.label,
              lmStudioRunner(server, allowed, http),
            ),
      ),
    );

  const linkedServer = Effect.fn("BackgroundModels.linkedServer")(function* (
    instanceId: ProviderInstanceId,
  ) {
    const settings = yield* settingsService.getSettings.pipe(Effect.option);
    if (Option.isNone(settings)) return undefined;
    const serverId = settings.value.providerInstances[instanceId]?.inferenceServerId;
    const config = serverId === undefined ? undefined : settings.value.inferenceServers[serverId];
    if (serverId === undefined || config === undefined || !config.enabled) return undefined;
    const key = yield* apiKey(config.apiKey);
    if (key === undefined) return undefined;
    return {
      serverId,
      server: {
        baseUrl: config.baseUrl,
        apiKey: key,
        label: config.displayName ?? config.baseUrl,
      } satisfies LmStudioServer,
    };
  });

  const runLocal = Effect.fn("BackgroundModels.runLocal")(function* <A>(
    operation: string,
    selection: ModelSelection,
    provider: ServerProvider,
    run: (
      selection: ModelSelection,
      service?: ProviderTextGeneration,
    ) => Effect.Effect<A, TextGenerationError>,
  ) {
    if (yield* isOff) return yield* offError(operation);
    yield* markUsed(selection.model);
    const target = {
      instanceId: selection.instanceId,
      model: selection.model,
      label: provider.displayName ?? selection.instanceId,
    };
    // Review guides need the agent's read-only tools, and a reasoning level the user chose is
    // kept by the agent path, so both stay on the harness.
    const linked =
      operation === "generateReviewGuide" || hasReasoningChoice(selection, provider)
        ? undefined
        : yield* linkedServer(selection.instanceId);
    const native =
      linked === undefined
        ? undefined
        : yield* lmStudioService(linked.server, servedModel(selection.model, linked.serverId));
    const served =
      native === undefined || linked === undefined
        ? selection
        : { ...selection, model: servedModel(selection.model, linked.serverId) };
    const harness = run(withBackgroundReasoning(selection, provider, operation));
    return yield* tracked(
      operation,
      target,
      native === undefined
        ? harness
        : run(served, native).pipe(Effect.catchIf(fallsBackToHarness, () => harness)),
    );
  });

  const tuneTextGenerator = Effect.fn("BackgroundModels.tuneTextGenerator")(function* (
    id: ProviderInstanceId,
    runner: TextGenerationOperations.Runner,
  ) {
    const settings = yield* settingsService.getSettings.pipe(Effect.option);
    const config = Option.isNone(settings)
      ? undefined
      : textGeneratorForSelection(settings.value, id);
    // A disabled generator keeps upstream's failing runner, so nothing reaches its server.
    if (config === undefined || !config.enabled || !isLocalModelAddress(config.baseUrl))
      return runner;
    const label = config.label ?? new URL(config.baseUrl).host;
    return ((request) =>
      Effect.gen(function* () {
        if (yield* isOff) return yield* offError(request.operation);
        yield* markUsed(request.modelSelection.model);
        const key = yield* apiKey(config.apiKey);
        // Attachments and a reasoning level the user chose only reach the model through the generator.
        const plain =
          (request.attachments?.length ?? 0) === 0 && !hasReasoningChoice(request.modelSelection);
        const native =
          key === undefined || !plain
            ? undefined
            : yield* lmStudioReasoningOptions(
                { baseUrl: config.baseUrl, apiKey: key, label },
                request.modelSelection.model,
              ).pipe(Effect.provideService(HttpClient.HttpClient, http));
        const target = { instanceId: id, model: request.modelSelection.model, label };
        return yield* tracked(
          request.operation,
          target,
          native === undefined || key === undefined
            ? runner(request)
            : lmStudioRunner(
                { baseUrl: config.baseUrl, apiKey: key, label },
                native,
                http,
              )(request),
        );
      })) satisfies TextGenerationOperations.Runner;
  });

  return BackgroundModels.of({
    runLocal,
    tuneTextGenerator,
    usedLocalModels: Ref.get(used).pipe(Effect.map((current) => [...current])),
    notices: Ref.get(slow).pipe(
      Effect.map((current) =>
        [...current.values()].filter((notice) => notice.timeouts >= SLOW_MODEL_TIMEOUTS),
      ),
    ),
    dismiss: Effect.fn("BackgroundModels.dismiss")(function* (key) {
      yield* Ref.update(slow, (current) => {
        const next = new Map(current);
        next.delete(keyOf(key));
        return next;
      });
    }),
  });
});

export const layer = Layer.effect(BackgroundModels, make).pipe(
  Layer.provide([SecretResolverLayer.layer, FetchHttpClient.layer]),
);

/** Upstream's one call: a local instance's request goes through `runLocal`, any other runs as is. */
export const runBackground = <A>(
  backgroundModels: Option.Option<BackgroundModels["Service"]>,
  operation: string,
  selection: ModelSelection,
  provider: ServerProvider | undefined,
  run: (
    selection: ModelSelection,
    service?: ProviderTextGeneration,
  ) => Effect.Effect<A, TextGenerationError>,
): Effect.Effect<A, TextGenerationError> =>
  Option.isSome(backgroundModels) && provider?.inference === "local"
    ? backgroundModels.value.runLocal(operation, selection, provider, run)
    : run(
        provider?.inference === "local"
          ? withBackgroundReasoning(selection, provider, operation)
          : selection,
      );

/** A text generator's runner, tuned when the service is present. */
export const textGeneratorRunner = Effect.fn("BackgroundModels.textGeneratorRunner")(function* (
  backgroundModels: Option.Option<BackgroundModels["Service"]>,
  textGenerators: TextGenerators.TextGenerators["Service"],
  id: ProviderInstanceId,
) {
  const runner = yield* textGenerators.runner(id);
  if (runner === undefined || Option.isNone(backgroundModels)) return runner;
  return yield* backgroundModels.value.tuneTextGenerator(id, runner);
});
