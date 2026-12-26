import { InferenceServerId } from "@t3tools/contracts/inference";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import type { ProviderInstance } from "@t3tools/provider-core/server/driver";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ProviderInstallationGate from "../provider/ProviderInstallationGate.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as SourceControlProviderRegistry from "../sourceControl/SourceControlProviderRegistry.ts";
import * as TextGeneration from "./TextGeneration.ts";
import * as TextGenerators from "./TextGenerators.ts";

const codex = ProviderInstanceId.make("codex");
const piLocal = ProviderInstanceId.make("pi_local");
const claudeLocal = ProviderInstanceId.make("claude_local");

const snapshot = (
  instanceId: ProviderInstanceId,
  driver: string,
  models: ReadonlyArray<string>,
  overrides: Partial<ServerProvider> = {},
): ServerProvider => ({
  instanceId,
  driver: ProviderDriverKind.make(driver),
  enabled: true,
  installed: true,
  version: null,
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-11-07T00:00:00.000Z",
  models: models.map((slug) => ({ slug, name: slug, isCustom: false, capabilities: null })),
  slashCommands: [],
  skills: [],
  ...overrides,
});

function setup(input: {
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly settings?: Parameters<typeof ServerSettings.ServerSettingsService.layerTest>[0];
  /** A text generator id whose runner must never be reached. */
  readonly textGenerator?: ProviderInstanceId;
}) {
  const calls: Array<ModelSelection> = [];
  const instance = (provider: ServerProvider) =>
    ({
      instanceId: provider.instanceId,
      // As the Codex and Claude drivers declare it.
      investigatesCheckout: provider.driver === "codex" || provider.driver === "claudeAgent",
      snapshot: { getSnapshot: Effect.succeed(provider) },
      textGeneration: {
        generateCommitMessage: ({ modelSelection }: { modelSelection: ModelSelection }) =>
          Effect.sync(() => {
            calls.push(modelSelection);
            return { subject: "s", body: "" };
          }),
        generateReviewGuide: ({ modelSelection }: { modelSelection: ModelSelection }) =>
          Effect.sync(() => {
            calls.push(modelSelection);
            return { guide: "g" };
          }),
      },
    }) as unknown as ProviderInstance;
  const instances = input.providers.map(instance);
  const layer = Layer.effect(TextGeneration.TextGeneration, TextGeneration.make).pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.mock(ProviderInstanceRegistry.ProviderInstanceRegistry)({
          listInstances: Effect.succeed(instances),
          getInstance: (id) =>
            Effect.succeed(instances.find((candidate) => candidate.instanceId === id)),
        }),
        Layer.mock(SourceControlProviderRegistry.SourceControlProviderRegistry)({
          resolveLink: () => Effect.die("unused"),
        }),
        ProviderInstallationGate.layer,
        Layer.mock(TextGenerators.TextGenerators)({
          runner: (id) =>
            Effect.succeed(
              id === input.textGenerator
                ? () => Effect.die("the text generator should not run")
                : undefined,
            ),
          listModels: () => Effect.die("unused"),
        }),
        ServerSettings.ServerSettingsService.layerTest(input.settings ?? {}),
      ),
    ),
  );
  const commit = (modelSelection: ModelSelection) =>
    Effect.gen(function* () {
      const service = yield* TextGeneration.TextGeneration;
      return yield* service.generateCommitMessage({
        cwd: "/repo",
        branch: null,
        stagedSummary: "",
        stagedPatch: "",
        modelSelection,
      });
    }).pipe(Effect.provide(layer));
  const reviewGuide = (modelSelection: ModelSelection) =>
    Effect.gen(function* () {
      const service = yield* TextGeneration.TextGeneration;
      return yield* service.generateReviewGuide({
        cwd: "/repo",
        modelSelection,
      } as Parameters<typeof service.generateReviewGuide>[0]);
    }).pipe(Effect.provide(layer));
  return { calls, commit, reviewGuide };
}

const markedLocal = {
  providerInstances: {
    [piLocal]: {
      driver: ProviderDriverKind.make("pi"),
      inference: "local" as const,
      enabled: true,
    },
  },
};
const builtIn = DEFAULT_SERVER_SETTINGS.textGenerationModelSelection;

describe("TextGeneration local-first routing", () => {
  it.effect("sends the untouched default to a ready local model", () => {
    const fixture = setup({
      providers: [
        snapshot(codex, "codex", ["gpt-6-luna"]),
        snapshot(piLocal, "pi", ["default", "tensorfold/GLM-5.3-Flash"], { inference: "local" }),
      ],
      settings: markedLocal,
    });
    return Effect.gen(function* () {
      yield* fixture.commit(builtIn);
      expect(fixture.calls).toEqual([{ instanceId: piLocal, model: "tensorfold/GLM-5.3-Flash" }]);
    });
  });

  it.effect("asks a substituted local model for low reasoning when it offers it", () => {
    const thinking = {
      optionDescriptors: [
        {
          id: "thinking",
          label: "Thinking",
          type: "select" as const,
          options: ["off", "low", "high"].map((id) => ({
            id,
            label: id,
            ...(id === "high" ? { isDefault: true } : {}),
          })),
        },
      ],
    };
    const local = snapshot(piLocal, "pi", ["rtx/GLM-5.3-Flash"], { inference: "local" });
    const fixture = setup({
      providers: [
        snapshot(codex, "codex", ["gpt-6-luna"]),
        { ...local, models: local.models.map((model) => ({ ...model, capabilities: thinking })) },
      ],
      settings: markedLocal,
    });
    return Effect.gen(function* () {
      yield* fixture.commit(builtIn);
      expect(fixture.calls).toEqual([
        {
          instanceId: piLocal,
          model: "rtx/GLM-5.3-Flash",
          options: [{ id: "thinking", value: "low" }],
        },
      ]);
    });
  });

  it.effect("tunes reasoning on a local model the user picked, keeping a level they set", () => {
    const thinking = {
      optionDescriptors: [
        {
          id: "thinking",
          label: "Thinking",
          type: "select" as const,
          options: ["off", "low", "high"].map((id) => ({ id, label: id })),
        },
      ],
    };
    const local = snapshot(piLocal, "pi", ["rtx/GLM-5.3-Flash"], { inference: "local" });
    const fixture = setup({
      providers: [
        { ...local, models: local.models.map((model) => ({ ...model, capabilities: thinking })) },
      ],
      settings: { ...markedLocal, textGenerationModelSelectionExplicit: true },
    });
    const picked = { instanceId: piLocal, model: "rtx/GLM-5.3-Flash" };
    const chosen = { ...picked, options: [{ id: "thinking", value: "high" }] };
    return Effect.gen(function* () {
      yield* fixture.commit(picked);
      yield* fixture.commit(chosen);
      expect(fixture.calls).toEqual([
        { ...picked, options: [{ id: "thinking", value: "low" }] },
        chosen,
      ]);
    });
  });

  it.effect("keeps a model the user picked, even the built-in one", () => {
    const fixture = setup({
      providers: [
        snapshot(codex, "codex", ["gpt-6-luna"]),
        snapshot(piLocal, "pi", ["tensorfold/GLM-5.3-Flash"], { inference: "local" }),
      ],
      settings: { ...markedLocal, textGenerationModelSelectionExplicit: true },
    });
    return Effect.gen(function* () {
      yield* fixture.commit(builtIn);
      expect(fixture.calls).toEqual([builtIn]);
    });
  });

  it.effect("refuses to send background writing to the cloud when no local model is ready", () => {
    const localOnly = { textGenerationFallback: "local" as const };
    const unavailableLocal = setup({
      providers: [
        snapshot(codex, "codex", ["gpt-6-luna"]),
        snapshot(piLocal, "pi", ["tensorfold/GLM-5.3-Flash"], {
          inference: "local",
          status: "error",
          installed: false,
        }),
      ],
      settings: { ...markedLocal, ...localOnly },
    });
    // "Local models only" also holds before any instance is marked local.
    const nothingLocal = setup({
      providers: [snapshot(codex, "codex", ["gpt-6-luna"])],
      settings: localOnly,
    });
    return Effect.gen(function* () {
      for (const fixture of [unavailableLocal, nothingLocal]) {
        const error = yield* Effect.flip(fixture.commit(builtIn));
        expect(error.message).toContain("No local model is ready");
        expect(fixture.calls).toEqual([]);
      }
    });
  });

  it.effect("skips local models while they are off: the cloud when allowed, else nothing", () => {
    const glm = { instanceId: piLocal, model: "tensorfold/GLM-5.3-Flash" };
    const providers = [
      snapshot(codex, "codex", ["gpt-6-luna"]),
      snapshot(piLocal, "pi", ["tensorfold/GLM-5.3-Flash"], { inference: "local" as const }),
    ];
    const off = { ...markedLocal, cmdeck: { localModelsOff: true } };
    const cloudAllowed = setup({ providers, settings: { ...off, textGenerationFallback: "any" } });
    const localOnly = setup({ providers, settings: { ...off, textGenerationFallback: "local" } });
    return Effect.gen(function* () {
      yield* cloudAllowed.commit(glm);
      expect(cloudAllowed.calls.map((call) => call.instanceId)).toEqual([codex]);
      yield* Effect.flip(localOnly.commit(glm));
      expect(localOnly.calls).toEqual([]);
    });
  });

  it.effect("falls back past a local text generator while local models are off", () => {
    const generator = { instanceId: ProviderInstanceId.make("lmstudio_text"), model: "qwen3-8b" };
    const providers = [snapshot(codex, "codex", ["gpt-6-luna"])];
    const off = {
      cmdeck: { localModelsOff: true },
      textGenerators: {
        [generator.instanceId]: {
          kind: "openaiCompatible" as const,
          baseUrl: "http://127.0.0.1:1234/v1",
          apiKey: "",
          enabled: true,
        },
      },
    };
    const cloudAllowed = setup({
      providers,
      settings: { ...off, textGenerationFallback: "any" },
      textGenerator: generator.instanceId,
    });
    const noFallback = setup({
      providers,
      settings: { ...off, textGenerationFallback: "none" },
      textGenerator: generator.instanceId,
    });
    return Effect.gen(function* () {
      yield* cloudAllowed.commit(generator);
      expect(cloudAllowed.calls.map((call) => call.instanceId)).toEqual([codex]);
      const refused = yield* Effect.flip(noFallback.commit(generator));
      expect(refused).toMatchObject({ detail: expect.stringContaining("Local models are off") });
      expect(noFallback.calls).toEqual([]);
    });
  });

  it.effect("keeps background writing local by default once a model server is registered", () => {
    const fixture = setup({
      providers: [snapshot(codex, "codex", ["gpt-6-luna"])],
      settings: {
        inferenceServers: {
          [InferenceServerId.make("rtx")]: { baseUrl: "http://rtx:8080/v1", enabled: true },
        },
      },
    });
    return Effect.gen(function* () {
      const error = yield* Effect.flip(fixture.commit(builtIn));
      expect(error.message).toContain("No local model is ready");
      expect(fixture.calls).toEqual([]);
    });
  });

  it.effect("sends background writing to the cloud only when the user chose it", () => {
    const luna = { instanceId: codex, model: "gpt-6-luna" };
    const chosen = setup({
      providers: [snapshot(codex, "codex", ["gpt-6-luna"])],
      settings: { textGenerationModelSelection: luna, textGenerationModelSelectionExplicit: true },
    });
    const anyProvider = setup({
      providers: [snapshot(codex, "codex", ["gpt-6-luna"])],
      settings: { textGenerationFallback: "any" },
    });
    return Effect.gen(function* () {
      yield* chosen.commit(luna);
      expect(chosen.calls).toEqual([luna]);
      yield* anyProvider.commit(builtIn);
      expect(anyProvider.calls).toHaveLength(1);
    });
  });

  it.effect("routes review guides only to an investigating local instance", () => {
    const fixture = setup({
      providers: [
        snapshot(piLocal, "pi", ["tensorfold/GLM-5.3-Flash"], { inference: "local" }),
        snapshot(claudeLocal, "claudeAgent", ["glm"], { inference: "local" }),
      ],
      settings: {
        providerInstances: {
          ...markedLocal.providerInstances,
          [claudeLocal]: {
            driver: ProviderDriverKind.make("claudeAgent"),
            inference: "local" as const,
            enabled: true,
          },
        },
      },
    });
    return Effect.gen(function* () {
      yield* fixture.reviewGuide({ instanceId: piLocal, model: "tensorfold/GLM-5.3-Flash" });
      expect(fixture.calls).toEqual([{ instanceId: claudeLocal, model: "glm" }]);
    });
  });
});
