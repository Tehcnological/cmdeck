// `cmdeck pair` mints links in the server's database, which a desktop-held secrets key keeps it out
// of. Then it asks the running server for the link instead, signed in with the session that
// server published for CLI commands, at the address it published beside it.
import type { AuthGrantScope } from "@t3tools/contracts/auth";
import {
  EnvironmentAuthInvalidError,
  EnvironmentHttpApi,
} from "@t3tools/contracts/environmentHttp";
import * as CliError from "effect/cli/CliError";
import type * as DateTime from "effect/DateTime";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpApiClient from "effect/http-api/HttpApiClient";

import * as ServerConfig from "../../config.ts";
import * as ManagedPolicy from "../../policy/ManagedPolicy.ts";
import * as ServerSettings from "../../serverSettings.ts";
import { CliSessionRevokedError, readPublished } from "./CliSignIn.ts";
import {
  DESKTOP_KEY_FILE,
  KEY_FILE,
  KEYS_DIR_NAME,
  SecretsKeyError,
  TPM_KEY_FILE,
} from "./SecretsKey.ts";

const SETTINGS_PATH = "Settings > Sharing & access > Create link";
const isAuthInvalid = Schema.is(EnvironmentAuthInvalidError);

export class PairThroughAppError extends Schema.TaggedError<PairThroughAppError>()(
  "PairThroughAppError",
  { detail: Schema.String, cause: Schema.optional(Schema.Defect()) },
) {
  override get message(): string {
    return `${this.detail} Or create the link in the desktop app: ${SETTINGS_PATH}.`;
  }

  // The message says what to do instead, so the CLI prints it instead of a stack trace.
  override get [CliError.userMessage]() {
    return this.message;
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
    readonly scopes: ReadonlyArray<AuthGrantScope>;
    readonly ttl: Option.Option<Duration.Duration>;
    readonly label: Option.Option<string>;
  },
) {
  const published = yield* readPublished(input.config.baseDir);
  if (
    Option.isNone(published) ||
    published.value.pairing === undefined ||
    published.value.origin === undefined
  ) {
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
  // Never the address in `userdata`, which a process that cannot read `keys/` may rewrite.
  const { origin, pairing } = published.value;
  const client = yield* HttpApiClient.make(EnvironmentHttpApi, {
    baseUrl: origin,
    transformClient: HttpClient.mapRequest(HttpClientRequest.bearerToken(pairing.token)),
  }).pipe(Effect.provide(FetchHttpClient.layer));
  const issued = yield* client.auth
    .pairingCredential({
      headers: {},
      payload: { scopes: input.scopes, label: Option.getOrElse(input.label, () => "t3 pair") },
    })
    .pipe(
      Effect.mapError((cause) =>
        isAuthInvalid(cause) && cause.reason === "invalid_credential"
          ? new CliSessionRevokedError({ cause })
          : new PairThroughAppError({
              detail: `The CMDeck server at ${origin} did not create the link: ${cause.message}`,
              cause,
            }),
      ),
    );
  const settings = yield* ServerSettings.readServerSettingsFromDisk.pipe(
    Effect.provide(Layer.merge(ServerConfig.layer(input.config), ManagedPolicy.layer)),
  );
  // A pin makes the client demand E2EE, which a host with it off refuses.
  if (settings.e2eeMode === "off") return { issued, serverIdentityKey: undefined } satisfies Minted;
  const identityKey = published.value.identityKey;
  if (identityKey === undefined) {
    return yield* new PairThroughAppError({
      detail:
        "Its running server published no E2EE key, so a link would not pin it. Restart the app to update it.",
    });
  }
  return { issued, serverIdentityKey: identityKey } satisfies Minted;
});

export const OPEN_DESKTOP_HINT =
  "Open CMDeck desktop: it keeps the secrets key for this data folder, so `cmdeck serve` cannot start a server for it.";

/** True when only the desktop app can unwrap a data folder's secrets key, the case `SecretsKey.resolve` refuses. */
export const isDesktopKeyed = Effect.fn("CliPairing.isDesktopKeyed")(function* (
  baseDirs: ReadonlyArray<string>,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const has = (baseDir: string, file: string) =>
    fileSystem
      .exists(path.join(baseDir, KEYS_DIR_NAME, file))
      .pipe(Effect.orElseSucceed(() => false));
  for (const baseDir of baseDirs) {
    if (
      (yield* has(baseDir, DESKTOP_KEY_FILE)) &&
      !(yield* has(baseDir, KEY_FILE)) &&
      !(yield* has(baseDir, TPM_KEY_FILE))
    ) {
      return true;
    }
  }
  return false;
});

/** Mints locally, or through the running server when the desktop app keeps the secrets key. */
export const orThroughRunningApp = <E, R>(
  local: Effect.Effect<Minted, E | SecretsKeyError, R>,
  input: Parameters<typeof throughApp>[1],
) => local.pipe(Effect.catchIf(Schema.is(SecretsKeyError), (error) => throughApp(error, input)));
