import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ServerSettings from "../../serverSettings.ts";
import { BackgroundModels } from "../backgroundModels/BackgroundModels.ts";
import { LocalEngineManager } from "../localEngines/LocalEngineManager.ts";
import { LocalModels, make } from "./LocalModels.ts";

const setup = () => {
  const unloadCalls: Array<ReadonlyArray<string>> = [];
  const layer = Layer.effect(LocalModels, make).pipe(
    Layer.provideMerge(ServerSettings.layerTest({})),
    Layer.provide(
      Layer.mock(LocalEngineManager)({
        unloadOwn: (used) =>
          Effect.sync(() => {
            unloadCalls.push(used);
            return ["qwen/qwen3-8b"];
          }),
      }),
    ),
    Layer.provide(
      Layer.mock(BackgroundModels)({ usedLocalModels: Effect.succeed(["qwen/qwen3-8b"]) }),
    ),
  );
  return { unloadCalls, layer };
};

describe("LocalModels", () => {
  it.effect("turning off saves the setting and unloads the models CMDeck used", () => {
    const { unloadCalls, layer } = setup();
    return Effect.gen(function* () {
      const result = yield* (yield* LocalModels).setEnabled(false);
      expect(result).toEqual({ enabled: false, unloaded: ["qwen/qwen3-8b"] });
      expect(unloadCalls).toEqual([["qwen/qwen3-8b"]]);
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
});
