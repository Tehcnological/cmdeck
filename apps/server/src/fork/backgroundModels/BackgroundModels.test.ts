import { TextGenerationError } from "@t3tools/contracts/git";
import { InferenceServerId } from "@t3tools/contracts/inference";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import type { ProviderTextGeneration } from "@t3tools/provider-core/server/textGeneration";
import * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as TestClock from "effect/testing/TestClock";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import * as ServerSettings from "../../serverSettings.ts";
import * as BackgroundModels from "./BackgroundModels.ts";

const instanceId = ProviderInstanceId.make("pi_local");
const serverId = InferenceServerId.make("lmstudio");
const model = "t3-lmstudio/prism-ml/bonsai-27b";

const provider: ServerProvider = {
  instanceId,
  driver: ProviderDriverKind.make("pi"),
  displayName: "Pi on cmd2",
  enabled: true,
  installed: true,
  version: null,
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-11-29T00:00:00.000Z",
  inference: "local",
  models: [{ slug: model, name: "bonsai-27b", isCustom: false, capabilities: null }],
  slashCommands: [],
  skills: [],
};

interface Sent {
  readonly url: string;
  readonly body: unknown;
}

const setup = (
  respond: (url: string) => { status: number; body: unknown },
  extraSettings: Parameters<typeof ServerSettings.layerTest>[0] = {},
) => {
  const sent: Array<Sent> = [];
  const http = HttpClient.make((request) =>
    Effect.sync(() => {
      const body =
        request.body._tag === "Uint8Array"
          ? JSON.parse(new TextDecoder().decode(request.body.body))
          : undefined;
      sent.push({ url: request.url, body });
      const reply = respond(request.url);
      return HttpClientResponse.fromWeb(
        request,
        Response.json(reply.body, { status: reply.status }),
      );
    }),
  );
  const layer = Layer.effect(BackgroundModels.BackgroundModels, BackgroundModels.make).pipe(
    Layer.provide(Layer.succeed(HttpClient.HttpClient, http)),
    Layer.provide(Layer.mock(SecretResolver.SecretResolver)({})),
    Layer.provide(
      ServerSettings.layerTest({
        providerInstances: {
          [instanceId]: { driver: ProviderDriverKind.make("pi"), inferenceServerId: serverId },
        },
        inferenceServers: {
          [serverId]: { displayName: "cmd2", baseUrl: "http://192.168.5.20:1234/v1", apiKey: "" },
        },
        ...extraSettings,
      }),
    ),
  );
  return { sent, layer };
};

const titleRun =
  (onHarness: Effect.Effect<{ title: string }, TextGenerationError>) =>
  (selection: ModelSelection, service?: ProviderTextGeneration) =>
    service === undefined
      ? onHarness
      : service.generateThreadTitle({
          cwd: "",
          message: "Fix the login bug",
          modelSelection: selection,
        });

const lmStudio = (url: string) =>
  url.endsWith("/api/v1/models")
    ? {
        status: 200,
        body: {
          models: [
            {
              type: "llm",
              key: "prism-ml/bonsai-27b",
              capabilities: { reasoning: { allowed_options: ["off", "on"], default: "on" } },
            },
          ],
        },
      }
    : {
        status: 200,
        body: {
          output: [
            { type: "reasoning", content: "thinking..." },
            { type: "message", content: '{"title":"Fix login bug"}' },
          ],
        },
      };

describe("BackgroundModels", () => {
  it.effect("sends LM Studio's native chat with reasoning off and an output cap", () => {
    const { sent, layer } = setup(lmStudio);
    return Effect.gen(function* () {
      const service = yield* BackgroundModels.BackgroundModels;
      const result = yield* service.runLocal(
        "generateThreadTitle",
        { instanceId, model },
        provider,
        titleRun(Effect.die("the harness should not run")),
      );
      expect(result.title).toBe("Fix login bug");
      expect(sent.map((request) => request.url)).toEqual([
        "http://192.168.5.20:1234/api/v1/models",
        "http://192.168.5.20:1234/api/v1/chat",
      ]);
      expect(sent[1]?.body).toMatchObject({
        model: "prism-ml/bonsai-27b",
        reasoning: "off",
        max_output_tokens: 256,
        stream: false,
        store: false,
      });
    }).pipe(Effect.provide(layer));
  });

  it.effect("leaves another server's requests to the harness", () => {
    const { sent, layer } = setup(() => ({ status: 404, body: { error: "not found" } }));
    return Effect.gen(function* () {
      const service = yield* BackgroundModels.BackgroundModels;
      const result = yield* service.runLocal(
        "generateThreadTitle",
        { instanceId, model },
        provider,
        titleRun(Effect.succeed({ title: "From Pi" })),
      );
      expect(result.title).toBe("From Pi");
      expect(sent.map((request) => request.url)).toEqual([
        "http://192.168.5.20:1234/api/v1/models",
      ]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("flags a model after repeated timeouts until it succeeds or is dismissed", () => {
    const { layer } = setup(() => ({ status: 404, body: {} }));
    return Effect.gen(function* () {
      const service = yield* BackgroundModels.BackgroundModels;
      const timeOut = Effect.gen(function* () {
        const fiber = yield* service
          .runLocal("generateBranchName", { instanceId, model }, provider, () => Effect.never)
          .pipe(Effect.flip, Effect.forkChild);
        yield* TestClock.adjust("19 seconds");
        return yield* Fiber.join(fiber);
      });
      const first = yield* timeOut;
      expect(first.detail).toContain("Timed out after 18s");
      yield* timeOut;
      expect(yield* service.notices).toEqual([]);
      yield* timeOut;
      expect(yield* service.notices).toEqual([
        { instanceId, model, label: "Pi on cmd2", timeouts: 3 },
      ]);

      yield* service.runLocal("generateBranchName", { instanceId, model }, provider, () =>
        Effect.succeed("ok"),
      );
      expect(yield* service.notices).toEqual([]);

      for (let attempt = 0; attempt < BackgroundModels.SLOW_MODEL_TIMEOUTS; attempt++) {
        yield* timeOut;
      }
      expect(yield* service.notices).toHaveLength(1);
      yield* service.dismiss({ instanceId, model });
      expect(yield* service.notices).toEqual([]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("keeps a request with attached images on the harness", () => {
    const { sent, layer } = setup(lmStudio);
    return Effect.gen(function* () {
      const service = yield* BackgroundModels.BackgroundModels;
      const result = yield* service.runLocal(
        "generateThreadTitle",
        { instanceId, model },
        provider,
        (selection, native) =>
          native === undefined
            ? Effect.succeed({ title: "From Pi" })
            : native.generateThreadTitle({
                cwd: "",
                message: "What is wrong here?",
                modelSelection: selection,
                attachments: [
                  {
                    type: "image",
                    id: "shot-1",
                    name: "shot.png",
                    mimeType: "image/png",
                    sizeBytes: 10,
                  },
                ],
              }),
      );
      expect(result.title).toBe("From Pi");
      expect(sent.map((request) => request.url)).not.toContain(
        "http://192.168.5.20:1234/api/v1/chat",
      );
    }).pipe(Effect.provide(layer));
  });

  it.effect("keeps a reasoning level the user chose on the harness, unchanged", () => {
    const { sent, layer } = setup(lmStudio);
    return Effect.gen(function* () {
      const service = yield* BackgroundModels.BackgroundModels;
      const chosen = { instanceId, model, options: [{ id: "thinking", value: "high" }] };
      const seen: Array<ModelSelection> = [];
      yield* service.runLocal("generateCommitMessage", chosen, provider, (selection, native) =>
        Effect.sync(() => {
          expect(native).toBeUndefined();
          seen.push(selection);
        }),
      );
      expect(seen).toEqual([chosen]);
      expect(sent).toEqual([]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("leaves a disabled text generator's failing runner in place", () => {
    const generatorId = ProviderInstanceId.make("lmstudio_text");
    const { sent, layer } = setup(lmStudio, {
      textGenerators: {
        [generatorId]: {
          kind: "openaiCompatible",
          baseUrl: "http://127.0.0.1:1234/v1",
          apiKey: "",
          enabled: false,
        },
      },
    });
    return Effect.gen(function* () {
      const service = yield* BackgroundModels.BackgroundModels;
      const runner = () =>
        Effect.fail(new TextGenerationError({ operation: "generateThreadTitle", detail: "off" }));
      const tuned = yield* service.tuneTextGenerator(generatorId, runner);
      expect(tuned).toBe(runner);
      expect(sent).toEqual([]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("leaves cloud instances untouched", () => {
    const { sent, layer } = setup(lmStudio);
    return Effect.gen(function* () {
      const background = yield* Effect.serviceOption(BackgroundModels.BackgroundModels);
      const seen: Array<ModelSelection> = [];
      yield* BackgroundModels.runBackground(
        background,
        "generateThreadTitle",
        { instanceId, model },
        { ...provider, inference: "cloud" },
        (selection) => Effect.sync(() => seen.push(selection)),
      );
      expect(seen).toEqual([{ instanceId, model }]);
      expect(sent).toEqual([]);
    }).pipe(Effect.provide(layer));
  });

  it.effect(
    "sends nothing to a local instance or text generator while local models are off",
    () => {
      const generatorId = ProviderInstanceId.make("lmstudio_text");
      const { sent, layer } = setup(lmStudio, {
        cmdeck: { localModelsOff: true },
        textGenerators: {
          [generatorId]: {
            kind: "openaiCompatible",
            baseUrl: "http://127.0.0.1:1234/v1",
            apiKey: "",
            enabled: true,
          },
        },
      });
      return Effect.gen(function* () {
        const service = yield* BackgroundModels.BackgroundModels;
        const refused = yield* service
          .runLocal(
            "generateThreadTitle",
            { instanceId, model },
            provider,
            titleRun(Effect.die("the harness should not run")),
          )
          .pipe(Effect.flip);
        expect(refused.detail).toContain("Local models are off");
        const tuned = yield* service.tuneTextGenerator(generatorId, () =>
          Effect.die("the generator should not run"),
        );
        const refusedGenerator = yield* tuned({
          operation: "generateThreadTitle",
          cwd: "",
          prompt: "title",
          outputSchema: Schema.Struct({ title: Schema.String }),
          modelSelection: { instanceId: generatorId, model: "qwen/qwen3-8b" },
        }).pipe(Effect.flip);
        expect(refusedGenerator.detail).toContain("Local models are off");
        expect(sent).toEqual([]);
        expect(yield* service.usedLocalModels).toEqual([]);
      }).pipe(Effect.provide(layer));
    },
  );

  it.effect("records the local models its requests reached, as the engine names them", () => {
    const { layer } = setup(lmStudio);
    return Effect.gen(function* () {
      const service = yield* BackgroundModels.BackgroundModels;
      yield* service.runLocal(
        "generateThreadTitle",
        { instanceId, model },
        provider,
        titleRun(Effect.die("the harness should not run")),
      );
      expect(yield* service.usedLocalModels).toEqual([
        { baseUrl: "http://192.168.5.20:1234/v1", model: "prism-ml/bonsai-27b" },
      ]);
    }).pipe(Effect.provide(layer));
  });

  it("treats only local instances as off while the switch is off", () => {
    const off = { cmdeck: { localModelsOff: true } };
    expect(BackgroundModels.localModelsOff(off, { inference: "local" })).toBe(true);
    expect(BackgroundModels.localModelsOff(off, { inference: "cloud" })).toBe(false);
    expect(BackgroundModels.localModelsOff(off, undefined)).toBe(false);
    expect(
      BackgroundModels.localModelsOff(
        { cmdeck: { localModelsOff: false } },
        { inference: "local" },
      ),
    ).toBe(false);
  });
});
