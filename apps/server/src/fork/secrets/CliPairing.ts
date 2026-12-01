// `cmdeck pair` mints links in the server's database, which a desktop-held secrets key keeps it out
// of. Then it asks the running server for the link instead, signed in with the session that
// server published for CLI commands.
import { type AuthGrantScope, EnvironmentHttpApi } from "@t3tools/contracts";
import type * as DateTime from "effect/DateTime";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpApiClient from "effect/http-api/HttpApiClient";
import { isLocalLoopbackHost } from "@t3tools/shared/hostClassification";

import * as ServerConfig from "../../config.ts";
import * as ManagedPolicy from "../../policy/ManagedPolicy.ts";
import * as ServerSettings from "../../serverSettings.ts";
import { readPublished } from "./CliSignIn.ts";
import { SecretsKeyError } from "./SecretsKey.ts";

const SETTINGS_PATH = "Settings > Sharing & access > Create link";

export class PairThroughAppError extends Schema.TaggedError<PairThroughAppError>()(
  "PairThroughAppError",
  { detail: Schema.String, cause: Schema.optional(Schema.Defect()) },
) {
  override get message(): string {
    return `${this.detail} Or create the link in the desktop app: ${SETTINGS_PATH}.`;
  }
}

interface Minted {
  readonly issued: { readonly credential: string; readonly expiresAt: DateTime.Utc };
  readonly serverIdentityKey: string | undefined;
}

const throughApp = Effect.fn("CliPairing.throughApp")(function* (
  keyError: SecretsKeyError,
  input: {
    readonly config: ServerConfig.ServerConfig["Service"];
    readonly origin: string;
    readonly scopes: ReadonlyArray<AuthGrantScope>;
    readonly ttl: Option.Option<Duration.Duration>;
    readonly label: Option.Option<string>;
  },
) {
  // The origin comes from a file outside `keys/`; the sign-in goes only to this machine.
  if (!isLocalLoopbackHost(new URL(input.origin).hostname)) {
    return yield* new PairThroughAppError({
      detail: `${keyError.problem} The running server's recorded address ${input.origin} is not on this machine, so \`cmdeck pair\` won't send it a sign-in.`,
    });
  }
  const published = yield* readPublished(input.config.baseDir);
  const pairing = Option.flatMap(published, (file) => Option.fromNullishOr(file.pairing));
  if (Option.isNone(pairing)) {
    return yield* new PairThroughAppError({
      detail: `${keyError.problem} Its running server left no sign-in for \`cmdeck pair\`; restart the app to update it.`,
    });
  }
  if (Option.isSome(input.ttl)) {
    return yield* new PairThroughAppError({
      detail:
        "While the desktop app keeps the secrets key, `cmdeck pair` cannot set --ttl. Leave it out for a 5-minute link.",
    });
  }
  const client = yield* HttpApiClient.make(EnvironmentHttpApi, {
    baseUrl: input.origin,
    transformClient: HttpClient.mapRequest(HttpClientRequest.bearerToken(pairing.value.token)),
  }).pipe(Effect.provide(FetchHttpClient.layer));
  const issued = yield* client.auth
    .pairingCredential({
      headers: {},
      payload: { scopes: input.scopes, label: Option.getOrElse(input.label, () => "t3 pair") },
    })
    .pipe(
      Effect.mapError(
        (cause) =>
          new PairThroughAppError({
            detail: `The CMDeck server at ${input.origin} did not create the link: ${cause.message}`,
            cause,
          }),
      ),
    );
  const settings = yield* ServerSettings.readServerSettingsFromDisk.pipe(
    Effect.provide(Layer.merge(ServerConfig.layer(input.config), ManagedPolicy.layer)),
  );
  // A pin makes the client demand E2EE, which a host with it off refuses.
  if (settings.e2eeMode === "off") return { issued, serverIdentityKey: undefined } satisfies Minted;
  const identityKey = Option.flatMap(published, (file) => Option.fromNullishOr(file.identityKey));
  if (Option.isNone(identityKey)) {
    return yield* new PairThroughAppError({
      detail:
        "Its running server published no E2EE key, so a link would not pin it. Restart the app to update it.",
    });
  }
  return { issued, serverIdentityKey: identityKey.value } satisfies Minted;
});

/** Mints locally, or through the running server when the desktop app keeps the secrets key. */
export const orThroughRunningApp = <E, R>(
  local: Effect.Effect<Minted, E | SecretsKeyError, R>,
  input: Parameters<typeof throughApp>[1],
) => local.pipe(Effect.catchIf(Schema.is(SecretsKeyError), (error) => throughApp(error, input)));
