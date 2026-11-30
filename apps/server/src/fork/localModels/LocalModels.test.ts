import { describe, expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";

import * as ServerSettings from "../../serverSettings.ts";
import { BackgroundModels } from "../backgroundModels/BackgroundModels.ts";
import { LocalEngineManager } from "../localEngines/LocalEngineManager.ts";
import { LocalModels, make } from "./LocalModels.ts";

const setup = () => {
  const used = [{ baseUrl: "http://127.0.0.1:1234/v1", model: "qwen/qwen3-8b" }];
  const unloadCalls: Array<typeof used> = [];
  const layer = Layer.effect(LocalModels, make).pipe(
    Layer.provideMerge(ServerSettings.layerTest({})),
    Layer.provide(
      Layer.mock(LocalEngineManager)({
        unloadOwn: (used) =>
          Effect.sync(() => {
            unloadCalls.push([...used]);
            return ["qwen/qwen3-8b"];
          }),
      }),
    ),
    Layer.provide(Layer.mock(BackgroundModels)({ usedLocalModels: Effect.succeed(used) })),
  );
  return { used, unloadCalls, layer };
};

describe("LocalModels", () => {
  it.effect("turning off saves the setting and unloads the models CMDeck used", () => {
    const { used, unloadCalls, layer } = setup();
    return Effect.gen(function* () {
      const result = yield* (yield* LocalModels).setEnabled(false);
      expect(result).toEqual({ enabled: false, unloaded: ["qwen/qwen3-8b"] });
      expect(unloadCalls).toEqual([used]);
      const settings = yield* (yield* ServerSettings.ServerSettingsService).getSettings;
      expect(settings.cmdeck.localModelsOff).toBe(true);
    }).pipe(Effect.provide(layer));
  });

  it.effect("turning on clears the setting and unloads nothing", () => {
    const { unloadCalls, layer } = setup();
    return Effect.gen(function* () {
      const localModels = yield* LocalModels;
      yield* localModels.setEnabled(false);
      const result = yield* localModels.setEnabled(true);
      expect(result).toEqual({ enabled: true, unloaded: [] });
      expect(unloadCalls).toHaveLength(1);
      const settings = yield* (yield* ServerSettings.ServerSettingsService).getSettings;
      expect(settings.cmdeck.localModelsOff).toBe(false);
    }).pipe(Effect.provide(layer));
  });

  it.effect("an on sent while an off is still unloading waits for that unload", () => {
    const events: Array<string> = [];
    return Effect.gen(function* () {
      const unloadStarted = yield* Deferred.make<void>();
      const releaseUnload = yield* Deferred.make<void>();
      const layer = Layer.effect(LocalModels, make).pipe(
        Layer.provideMerge(ServerSettings.layerTest({})),
        Layer.provide(
          Layer.mock(LocalEngineManager)({
            unloadOwn: () =>
              Deferred.succeed(unloadStarted, undefined).pipe(
                Effect.andThen(Deferred.await(releaseUnload)),
                Effect.andThen(Effect.sync(() => events.push("unloaded"))),
                Effect.as(["qwen/qwen3-8b"]),
              ),
          }),
        ),
        Layer.provide(Layer.mock(BackgroundModels)({ usedLocalModels: Effect.succeed([]) })),
      );
      yield* Effect.gen(function* () {
        const localModels = yield* LocalModels;
        const off = yield* localModels
          .setEnabled(false)
          .pipe(Effect.forkScoped({ startImmediately: true }));
        yield* Deferred.await(unloadStarted);
        const on = yield* localModels.setEnabled(true).pipe(
          Effect.tap(() => Effect.sync(() => events.push("on"))),
          Effect.forkScoped({ startImmediately: true }),
        );
        yield* Deferred.succeed(releaseUnload, undefined);
        yield* Fiber.join(off);
        yield* Fiber.join(on);
        expect(events).toEqual(["unloaded", "on"]);
        const settings = yield* (yield* ServerSettings.ServerSettingsService).getSettings;
        expect(settings.cmdeck.localModelsOff).toBe(false);
      }).pipe(Effect.provide(layer));
    }).pipe(Effect.scoped);
  });
});
