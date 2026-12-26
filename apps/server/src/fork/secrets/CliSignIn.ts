// A desktop app keeps the secrets key in the OS keychain, out of CLI commands' reach. So its backend
// publishes sessions in its keys folder while it runs, for CLI commands that cannot open the secret
// store: one for MCP, one that may mint pairing links, and the E2EE identity key `cmdeck pair` pins.
// The address to send them to is published beside them: `userdata` is not protected like `keys/`.
import { AuthStandardClientScopes } from "@t3tools/contracts/auth";
import { AuthSessionId } from "@t3tools/contracts/baseSchemas";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as CliError from "effect/cli/CliError";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as HttpServer from "effect/http/HttpServer";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";

import type * as EnvironmentAuth from "../../auth/EnvironmentAuth.ts";
import * as ServerE2eeIdentity from "../../auth/ServerE2eeIdentity.ts";
import * as ServerConfig from "../../config.ts";
import { AcpMcpBridgeError } from "../../mcp/AcpMcpStdioBridge.ts";
import * as PublishedCliSessions from "./publishedCliSessions.ts";
import * as SecretsKey from "./SecretsKey.ts";

/** In the keys folder, which agents' file tools cannot reach. */
export const SESSION_FILE = "cli-session.json";

const Session = Schema.Struct({ sessionId: AuthSessionId, token: Schema.String });
const PublishedSession = Schema.Struct({
  ...Session.fields,
  /** The running server's own address. Older backends leave it out; CLI commands then sign nothing in. */
  origin: Schema.optionalKey(Schema.String),
  /** Holds the scopes a pairing link can grant. Older backends leave it out. */
  pairing: Schema.optionalKey(Session),
  identityKey: Schema.optionalKey(Schema.String),
});
const PublishedSessionJson = Schema.fromJsonString(PublishedSession);
const decodePublished = Schema.decodeUnknownOption(PublishedSessionJson);
const encodePublished = Schema.encodeSync(PublishedSessionJson);

const sessionFile = (path: Path.Path, baseDir: string) =>
  path.join(baseDir, SecretsKey.KEYS_DIR_NAME, SESSION_FILE);

export const readPublished = Effect.fn("CliSignIn.readPublished")(function* (baseDir: string) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const text = yield* fileSystem
    .readFileString(sessionFile(path, baseDir))
    .pipe(Effect.orElseSucceed(() => ""));
  return decodePublished(text);
});

/** The server rejected the session its backend published: someone revoked it in Sharing & access. */
export class CliSessionRevokedError extends Schema.TaggedError<CliSessionRevokedError>()(
  "CliSessionRevokedError",
  { cause: Schema.optional(Schema.Defect()) },
) {
  override get message(): string {
    return "CMDeck's CLI session for this machine was revoked; restart CMDeck to restore it.";
  }

  // The message says how to recover, so the CLI prints it instead of a stack trace.
  override get [CliError.userMessage]() {
    return this.message;
  }
}

const isMcpBridgeError = Schema.is(AcpMcpBridgeError);

/**
 * Turns the MCP endpoint's 401 into `CliSessionRevokedError` when the token is the published one,
 * which only a restart replaces. Reissuing it here would undo the user's revoke.
 */
export const explainRevoked =
  (signIn: { readonly origin?: string }) =>
  <A, E extends { readonly cause: unknown }, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.mapError((error) =>
        signIn.origin !== undefined && isMcpBridgeError(error.cause) && error.cause.status === 401
          ? new CliSessionRevokedError({ cause: error })
          : error,
      ),
    );

type IssueError = Effect.Error<
  ReturnType<EnvironmentAuth.EnvironmentAuth["Service"]["issueMcpClientSession"]>
>;

export class CliSignIn extends Context.Service<
  CliSignIn,
  {
    /**
     * A bearer token for the running server's MCP endpoint, good until the scope closes. With
     * `origin`, the token came from the running server and may be sent only there.
     */
    readonly token: (
      label: string,
    ) => Effect.Effect<
      { readonly token: string; readonly origin?: string },
      IssueError,
      Scope.Scope
    >;
  }
>()("t3/fork/secrets/CliSignIn") {}

// Loads the database code lazily so CLI `--help` and stopped-server paths never import it.
const loadEnvironmentAuth = () => Effect.promise(() => import("../../auth/EnvironmentAuth.ts"));

const ownSession = Layer.unwrap(
  loadEnvironmentAuth().pipe(
    Effect.map((EnvironmentAuth) =>
      Layer.effect(
        CliSignIn,
        Effect.gen(function* () {
          const auth = yield* EnvironmentAuth.EnvironmentAuth;
          return CliSignIn.of({
            token: Effect.fn("CliSignIn.token")(function* (label: string) {
              const session = yield* Effect.acquireRelease(
                auth.issueMcpClientSession({
                  label,
                  // The CLI runs as the machine's owner. New threads still start at
                  // the project's default mode, never at this ceiling by default.
                  access: "full-access",
                  peerLink: false,
                  client: { deviceType: "bot" },
                }),
                (issued) => auth.revokeSession(issued.sessionId).pipe(Effect.ignore({ log: true })),
              );
              return { token: session.token };
            }),
          });
        }),
      ),
    ),
  ),
);

/** For CLI commands. Needs the CLI's ServerConfig. */
export const layerCli = (baseDir: string) =>
  Layer.unwrap(
    loadEnvironmentAuth().pipe(
      Effect.map((EnvironmentAuth) =>
        ownSession.pipe(
          Layer.provide(EnvironmentAuth.layerRuntime),
          Layer.catchTag("SecretsKeyError", (error) =>
            Layer.effect(
              CliSignIn,
              readPublished(baseDir).pipe(
                Effect.flatMap((published) => {
                  const file = Option.getOrUndefined(published);
                  if (file?.origin === undefined) return Effect.fail(error);
                  const { token, origin } = file;
                  // Shared by every command, so it outlives this one: the server revokes it.
                  return Effect.succeed(
                    CliSignIn.of({
                      token: Effect.fn("CliSignIn.published")(() =>
                        Effect.succeed({ token, origin }),
                      ),
                    }),
                  );
                }),
              ),
            ),
          ),
        ),
      ),
    ),
  );

/** For the server: publishes the CLI's session while a desktop-held key keeps CLI commands out. */
export const layer = Layer.unwrap(
  Effect.all([loadEnvironmentAuth(), Effect.promise(() => import("../../startupAccess.ts"))]).pipe(
    Effect.map(([EnvironmentAuth, { loopbackUrlHostForAddress }]) =>
      Layer.effectDiscard(
        Effect.gen(function* () {
          const config = yield* ServerConfig.ServerConfig;
          if (config.cmdeckSecretsKey === undefined) return;
          const address = (yield* HttpServer.HttpServer).address;
          if (typeof address === "string" || !("port" in address)) return;
          const origin = `http://${loopbackUrlHostForAddress(address)}:${address.port}`;
          const auth = yield* EnvironmentAuth.EnvironmentAuth;
          const fileSystem = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const file = sessionFile(path, config.baseDir);
          // A backend that crashed left its session behind.
          const stale = yield* readPublished(config.baseDir);
          if (Option.isSome(stale)) {
            for (const { sessionId } of [
              stale.value,
              ...(stale.value.pairing ? [stale.value.pairing] : []),
            ]) {
              yield* auth.revokeSession(sessionId).pipe(Effect.ignore({ log: true }));
            }
          }
          // Marked so Sharing & access can say the CLI uses them.
          const publish = (issued: { readonly sessionId: AuthSessionId }) =>
            Effect.sync(() => PublishedCliSessions.add(issued.sessionId));
          const revoke = (issued: { readonly sessionId: AuthSessionId }) =>
            auth
              .revokeSession(issued.sessionId)
              .pipe(
                Effect.ignore({ log: true }),
                Effect.ensuring(Effect.sync(() => PublishedCliSessions.remove(issued.sessionId))),
              );
          const session = yield* Effect.acquireRelease(
            auth
              .issueMcpClientSession({
                label: "t3 cli",
                access: "full-access",
                peerLink: false,
                client: { deviceType: "bot" },
              })
              .pipe(Effect.tap(publish)),
            revoke,
          );
          // The pairing endpoint only hands out scopes its caller holds. Accepted trade-off: that is every
          // standard client scope for 30 days, so its one power beyond the MCP session is `access:write`, and
          // a device paired with that scope keeps access after these sessions are revoked. Only a process that
          // can read `keys/` gets it, and that process already holds the full-access MCP session above.
          const pairing = yield* Effect.acquireRelease(
            auth
              .issueSession({ scopes: AuthStandardClientScopes, subject: "cli", label: "t3 pair" })
              .pipe(Effect.tap(publish)),
            revoke,
          );
          // Published even with E2EE off: `cmdeck pair` reads the current mode when it runs.
          const identity = yield* Effect.serviceOption(ServerE2eeIdentity.ServerE2eeIdentity);
          const identityKey = Option.isSome(identity)
            ? yield* identity.value.getDescriptor.pipe(
                Effect.map((descriptor) => descriptor.publicKeyBase64Url),
                Effect.option,
              )
            : Option.none();
          // An overlapping restart may already have published the next backend's file: leave that one.
          yield* Effect.addFinalizer(() =>
            readPublished(config.baseDir).pipe(
              Effect.flatMap((current) =>
                Option.isSome(current) && current.value.sessionId === session.sessionId
                  ? fileSystem.remove(file)
                  : Effect.void,
              ),
              Effect.ignore({ log: true }),
            ),
          );
          yield* writeFileStringAtomically({
            filePath: file,
            contents: encodePublished({
              sessionId: session.sessionId,
              token: session.token,
              origin,
              pairing: { sessionId: pairing.sessionId, token: pairing.token },
              ...(Option.isSome(identityKey) ? { identityKey: identityKey.value } : {}),
            }),
          });
        }).pipe(
          // Only CLI commands need it, so the server starts without it.
          Effect.catch((cause) =>
            Effect.logWarning("Could not publish a session for CLI commands.", { cause }),
          ),
        ),
      ),
    ),
  ),
);
