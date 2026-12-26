import { TextGenerationError } from "@t3tools/contracts/git";
import * as TextGenerationOperations from "@t3tools/provider-core/server/textGenerationOperations";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";

import { BACKGROUND_PROFILES, backgroundUseOf, pickReasoningLevel } from "./profiles.ts";

// LM Studio's OpenAI-compatible API has no documented reasoning switch; its native REST API does:
// https://lmstudio.ai/docs/developer/rest/chat (`reasoning`, `max_output_tokens`) and
// https://lmstudio.ai/docs/developer/rest/list (`capabilities.reasoning.allowed_options`).

export interface LmStudioServer {
  /** The server's base URL as configured; the native API sits at its origin. */
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly label: string;
}

const ModelList = Schema.Struct({
  models: Schema.Array(
    Schema.Struct({
      key: Schema.String,
      type: Schema.optional(Schema.String),
      capabilities: Schema.optional(
        Schema.Struct({
          reasoning: Schema.optional(
            Schema.Struct({ allowed_options: Schema.optional(Schema.Array(Schema.String)) }),
          ),
        }),
      ),
    }),
  ),
});

const ChatReply = Schema.Struct({
  output: Schema.Array(
    Schema.Struct({ type: Schema.String, content: Schema.optional(Schema.String) }),
  ),
});

// Short: a branch name gets 18 s of the launch's 20 s wait after this check.
const DETECT_TIMEOUT = "1500 millis";

const originOf = (baseUrl: string) => {
  try {
    return new URL(baseUrl).origin;
  } catch {
    return undefined;
  }
};

const authorized = (request: HttpClientRequest.HttpClientRequest, apiKey: string) =>
  apiKey === "" ? request : HttpClientRequest.bearerToken(request, apiKey);

const getJson = Effect.fn("BackgroundModels.lmStudioJson")(
  function* <S extends Schema.Top>(request: HttpClientRequest.HttpClientRequest, schema: S) {
    const http = yield* HttpClient.HttpClient;
    const response = yield* http.execute(request);
    if (response.status < 200 || response.status >= 300) {
      return yield* Effect.fail(`HTTP ${response.status}`);
    }
    return yield* Schema.decodeEffect(schema)(yield* response.json);
  },
  // A redirect could carry the key to another origin.
  Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
  Effect.provideService(HttpClient.TracerPropagationEnabled, false),
);

/**
 * The reasoning settings LM Studio allows for `model`, or undefined when `server` is not an LM
 * Studio server serving that model (any other server answers this path with an error).
 */
export const lmStudioReasoningOptions = Effect.fn("BackgroundModels.lmStudioReasoningOptions")(
  function* (server: LmStudioServer, model: string) {
    const origin = originOf(server.baseUrl);
    if (origin === undefined) return undefined;
    const list = yield* getJson(
      authorized(HttpClientRequest.get(`${origin}/api/v1/models`), server.apiKey),
      ModelList,
    ).pipe(Effect.timeout(DETECT_TIMEOUT), Effect.option);
    if (list._tag === "None") return undefined;
    const entry = list.value.models.find(
      (candidate) => candidate.key === model && (candidate.type ?? "llm") === "llm",
    );
    return entry === undefined ? undefined : (entry.capabilities?.reasoning?.allowed_options ?? []);
  },
);

const HARNESS_FALLBACK = "Sent through the agent, since the native chat takes no attachments.";

/** The native runner declined a request its caller should send through the agent instead. */
export const fallsBackToHarness = (error: TextGenerationError) => error.detail === HARNESS_FALLBACK;

/** One background request on LM Studio's native chat, tuned by its use's profile. */
export const lmStudioRunner =
  (
    server: LmStudioServer,
    allowedReasoning: ReadonlyArray<string>,
    http: HttpClient.HttpClient,
  ): TextGenerationOperations.Runner =>
  (request) => {
    // The native chat sends text only; the agent path forwards attached images.
    if ((request.attachments?.length ?? 0) > 0)
      return Effect.fail(
        new TextGenerationError({ operation: request.operation, detail: HARNESS_FALLBACK }),
      );
    const use = backgroundUseOf(request.operation);
    const profile = use === undefined ? undefined : BACKGROUND_PROFILES[use];
    const reasoning =
      profile === undefined ? undefined : pickReasoningLevel(profile.reasoning, allowedReasoning);
    const body = {
      model: request.modelSelection.model,
      input: request.prompt,
      stream: false,
      store: false,
      ...(profile === undefined ? {} : { max_output_tokens: profile.maxOutputTokens }),
      ...(reasoning === undefined ? {} : { reasoning }),
    };
    return getJson(
      authorized(
        HttpClientRequest.post(`${originOf(server.baseUrl)}/api/v1/chat`).pipe(
          HttpClientRequest.bodyJsonUnsafe(body),
        ),
        server.apiKey,
      ),
      ChatReply,
    ).pipe(
      Effect.provideService(HttpClient.HttpClient, http),
      Effect.mapError(
        (cause) =>
          new TextGenerationError({
            operation: request.operation,
            detail: `${server.label} could not generate text.`,
            cause,
          }),
      ),
      Effect.flatMap((reply) => {
        const text = reply.output
          .flatMap((item) => (item.type === "message" && item.content ? [item.content] : []))
          .join("")
          .trim();
        return text === ""
          ? Effect.fail(
              new TextGenerationError({
                operation: request.operation,
                detail: `${server.label} returned no text.`,
              }),
            )
          : TextGenerationOperations.decodeJsonReply(request, server.label, text);
      }),
    );
  };
