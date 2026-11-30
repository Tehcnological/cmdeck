// A CLI command signs itself in through the secret store, but a desktop app keeps the secrets key
// in the OS keychain, out of the CLI's reach. So a backend the desktop app started publishes one
// session in its keys folder for as long as it runs, and a CLI command that cannot open the
// secret store uses that.
import { AuthSessionId } from "@t3tools/contracts";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";

import * as EnvironmentAuth from "../../auth/EnvironmentAuth.ts";
import * as ServerConfig from "../../config.ts";
import * as SecretsKey from "./SecretsKey.ts";

/** In the keys folder, which agents' file tools cannot reach. */
export const SESSION_FILE = "cli-session.json";

const PublishedSession = Schema.Struct({ sessionId: AuthSessionId, token: Schema.String });
const PublishedSessionJson = Schema.fromJsonString(PublishedSession);
const decodePublished = Schema.decodeUnknownOption(PublishedSessionJson);
const encodePublished = Schema.encodeSync(PublishedSessionJson);

const sessionFile = (path: Path.Path, baseDir: string) =>
  path.join(baseDir, SecretsKey.KEYS_DIR_NAME, SESSION_FILE);

const readPublished = Effect.fn("CliSignIn.readPublished")(function* (baseDir: string) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const text = yield* fileSystem
    .readFileString(sessionFile(path, baseDir))
    .pipe(Effect.orElseSucceed(() => ""));
  return decodePublished(text);
});

type IssueError = Effect.Error<
  ReturnType<EnvironmentAuth.EnvironmentAuth["Service"]["issueMcpClientSession"]>
>;

export class CliSignIn extends Context.Service<
  CliSignIn,
  {
    /** A bearer token for the running server's MCP endpoint, good until the scope closes. */
    readonly token: (label: string) => Effect.Effect<string, IssueError, Scope.Scope>;
  }
>()("t3/fork/secrets/CliSignIn") {}

const ownSession = Layer.effect(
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
        return session.token;
      }),
    });
  }),
);

/** For CLI commands. Needs the CLI's ServerConfig. */
export const layerCli = (baseDir: string) =>
  ownSession.pipe(
    Layer.provide(EnvironmentAuth.layerRuntime),
    Layer.catchTag("SecretsKeyError", (error) =>
      Layer.effect(
        CliSignIn,
        readPublished(baseDir).pipe(
          Effect.flatMap(
            Option.match({
              onNone: () => Effect.fail(error),
              onSome: ({ token }) =>
                // Shared by every command, so it outlives this one: the server revokes it.
                Effect.succeed(
                  CliSignIn.of({
                    token: Effect.fn("CliSignIn.published")(() => Effect.succeed(token)),
                  }),
                ),
            }),
          ),
        ),
      ),
    ),
  );

/** For the server: publishes the CLI's session while a desktop-held key keeps CLI commands out. */
export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    if (config.cmdeckSecretsKey === undefined) return;
    const auth = yield* EnvironmentAuth.EnvironmentAuth;
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const file = sessionFile(path, config.baseDir);
    // A backend that crashed left its session behind.
    const stale = yield* readPublished(config.baseDir);
    if (Option.isSome(stale)) {
      yield* auth.revokeSession(stale.value.sessionId).pipe(Effect.ignore({ log: true }));
    }
    const session = yield* Effect.acquireRelease(
      auth.issueMcpClientSession({
        label: "t3 cli",
        access: "full-access",
        peerLink: false,
        client: { deviceType: "bot" },
      }),
      (issued) => auth.revokeSession(issued.sessionId).pipe(Effect.ignore({ log: true })),
    );
    yield* Effect.addFinalizer(() => fileSystem.remove(file).pipe(Effect.ignore({ log: true })));
    yield* writeFileStringAtomically({
      filePath: file,
      contents: encodePublished({ sessionId: session.sessionId, token: session.token }),
    });
  }).pipe(
    // Only CLI commands need it, so the server starts without it.
    Effect.catch((cause) =>
      Effect.logWarning("Could not publish a session for CLI commands.", { cause }),
    ),
  ),
);
