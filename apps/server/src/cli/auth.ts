import {
  AuthAccessWriteScope,
  AuthMcpClientAccess,
  AuthRevokePairingLinkInput,
  AuthStandardClientScopes,
} from "@t3tools/contracts/auth";
import { AuthSessionId } from "@t3tools/contracts/baseSchemas";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as References from "effect/References";
import * as Schema from "effect/Schema";
import * as Argument from "effect/cli/Argument";
import * as Command from "effect/cli/Command";
import * as Flag from "effect/cli/Flag";
import * as GlobalFlag from "effect/cli/GlobalFlag";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as RemoteMcpTokens from "../auth/RemoteMcpTokens.ts";
import * as ServerSecretStore from "../fork/secrets/EncryptedSecretStore.ts";

import {
  formatConnectDeviceList,
  formatIssuedPairingCredential,
  formatIssuedSession,
  formatPairingCredentialList,
  formatPairingRequestList,
  formatSessionList,
} from "../cliAuthFormat.ts";
import * as ServerConfig from "../config.ts";
import { authScopesFlag } from "./authScopes.ts";
import {
  authLocationFlags,
  type CliAuthLocationFlags,
  DurationFromString,
  resolveCliAuthConfig,
} from "./config.ts";
import * as RunningServer from "./runningServer.ts";
import * as AuditLog from "../fork/audit/AuditLog.ts";

const runWithEnvironmentAuth = Effect.fn("auth.runWithEnvironmentAuth")(function* <A, E, R>(
  flags: CliAuthLocationFlags,
  run: (environmentAuth: EnvironmentAuth.EnvironmentAuth["Service"]) => Effect.Effect<A, E, R>,
  options?: {
    readonly quietLogs?: boolean;
  },
) {
  const logLevel = yield* GlobalFlag.LogLevel;
  const config = yield* resolveCliAuthConfig(flags, logLevel, options);
  const minimumLogLevel = options?.quietLogs ? "Error" : config.logLevel;
  return yield* Effect.gen(function* () {
    const environmentAuth = yield* EnvironmentAuth.EnvironmentAuth;
    return yield* run(environmentAuth);
  }).pipe(
    Effect.provide(
      EnvironmentAuth.layerRuntime.pipe(
        Layer.provideMerge(ServerConfig.layer(config)),
        Layer.provide(Layer.succeed(References.MinimumLogLevel, minimumLogLevel)),
      ),
    ),
  );
});

/** Access changes go through a running server, which applies them to its open connections. */
const changeAccess = <A, E, R, E2, R2>(change: {
  readonly viaServer: (client: RunningServer.ServerClient) => Effect.Effect<A, E, R>;
  readonly locally: Effect.Effect<A, E2, R2>;
}) => RunningServer.changeState({ scopes: [AuthAccessWriteScope], ...change });

const ttlFlag = Flag.String("ttl").pipe(
  Flag.withSchema(DurationFromString),
  Flag.withDescription("TTL, for example `5m`, `1h`, `30d`, or `15 minutes`."),
  Flag.optional,
);

const jsonFlag = Flag.Boolean("json").pipe(
  Flag.withDescription("Emit JSON instead of human-readable output."),
  Flag.withDefault(false),
);

const labelFlag = Flag.String("label").pipe(
  Flag.withDescription("Optional human-readable label."),
  Flag.optional,
);

const subjectFlag = Flag.String("subject").pipe(
  Flag.withDescription("Optional session subject."),
  Flag.optional,
);

const baseUrlFlag = Flag.String("base-url").pipe(
  Flag.withSchema(
    Schema.URLFromString.pipe(
      Schema.check(
        Schema.makeFilter((url) => url.protocol === "http:" || url.protocol === "https:", {
          expected: "an http:// or https:// URL",
        }),
      ),
    ),
  ),
  Flag.withDescription("Optional public base URL used to print a ready `/pair#token=...` link."),
  Flag.optional,
);

const tokenOnlyFlag = Flag.Boolean("token-only").pipe(
  Flag.withDescription("Print only the issued bearer token."),
  Flag.withDefault(false),
);

const pairingCreateCommand = Command.make("create", {
  ...authLocationFlags,
  scopes: authScopesFlag(AuthStandardClientScopes),
  ttl: ttlFlag,
  label: labelFlag,
  baseUrl: baseUrlFlag,
  json: jsonFlag,
}).pipe(
  Command.withDescription("Issue a new client pairing token."),
  Command.withHandler((flags) =>
    runWithEnvironmentAuth(
      flags,
      (environmentAuth) =>
        Effect.gen(function* () {
          const issued = yield* environmentAuth.createPairingLink({
            scopes: flags.scopes,
            subject: "one-time-token",
            ...(Option.isSome(flags.ttl) ? { ttl: flags.ttl.value } : {}),
            ...(Option.isSome(flags.label) ? { label: flags.label.value } : {}),
          });
          const output = formatIssuedPairingCredential(issued, {
            json: flags.json,
            ...(Option.isSome(flags.baseUrl) ? { baseUrl: flags.baseUrl.value.href } : {}),
          });
          yield* Console.log(output);
        }),
      {
        quietLogs: flags.json,
      },
    ),
  ),
);

const pairingListCommand = Command.make("list", {
  ...authLocationFlags,
  json: jsonFlag,
}).pipe(
  Command.withDescription("List active client pairing tokens without revealing their secrets."),
  Command.withHandler((flags) =>
    runWithEnvironmentAuth(
      flags,
      (environmentAuth) =>
        Effect.gen(function* () {
          const pairingLinks = yield* environmentAuth.listPairingLinks({
            excludeSubjects: [EnvironmentAuth.INTERNAL_ADMINISTRATIVE_BOOTSTRAP_SUBJECT],
          });
          yield* Console.log(formatPairingCredentialList(pairingLinks, { json: flags.json }));
        }),
      {
        quietLogs: flags.json,
      },
    ),
  ),
);

const pairingRevokeCommand = Command.make("revoke", {
  ...authLocationFlags,
  id: Argument.String("id").pipe(
    Argument.withDescription("Pairing credential id to revoke."),
    // Same schema the server applies, so both paths revoke the same id.
    Argument.withSchema(AuthRevokePairingLinkInput.fields.id),
  ),
}).pipe(
  Command.withDescription("Revoke an active client pairing token."),
  Command.withHandler((flags) =>
    runWithEnvironmentAuth(flags, (environmentAuth) =>
      Effect.gen(function* () {
        const revoked = yield* changeAccess({
          viaServer: (client) =>
            client.auth
              .revokePairingLink({ headers: {}, payload: { id: flags.id } })
              .pipe(Effect.map((result) => result.revoked)),
          locally: environmentAuth.revokePairingLink(flags.id),
        });
        yield* Console.log(
          revoked
            ? `Revoked pairing credential ${flags.id}.\n`
            : `No active pairing credential found for ${flags.id}.\n`,
        );
      }),
    ),
  ),
);

const pairingListPendingCommand = Command.make("list-pending", {
  ...authLocationFlags,
  json: jsonFlag,
}).pipe(
  Command.withDescription("List devices waiting for approval to pair with a pairing token."),
  Command.withHandler((flags) =>
    runWithEnvironmentAuth(
      flags,
      (environmentAuth) =>
        Effect.gen(function* () {
          const pairingLinks = yield* environmentAuth.listPairingLinks();
          yield* Console.log(formatPairingRequestList(pairingLinks, { json: flags.json }));
        }),
      { quietLogs: flags.json },
    ),
  ),
);

const pendingIdArgument = Argument.String("id").pipe(
  Argument.withDescription("Pairing credential id of the waiting device, from `list-pending`."),
  Argument.withSchema(AuthRevokePairingLinkInput.fields.id),
);

const pairingApproveCommand = Command.make("approve", {
  ...authLocationFlags,
  id: pendingIdArgument,
}).pipe(
  Command.withDescription("Let the device waiting on a pairing token pair."),
  Command.withHandler((flags) =>
    runWithEnvironmentAuth(flags, (environmentAuth) =>
      Effect.gen(function* () {
        const approved = yield* changeAccess({
          viaServer: (client) =>
            client.auth
              .approveConnectDevice({ headers: {}, payload: { pairingLinkId: flags.id } })
              .pipe(Effect.map((result) => result.approved)),
          locally: environmentAuth
            .approveConnectDevice(flags.id)
            .pipe(Effect.tap(AuditLog.notePairingApprovedLocally(flags.id))),
        });
        yield* Console.log(
          approved
            ? `Approved ${flags.id}. The device pairs on its next try.\n`
            : `No device is waiting for approval on ${flags.id}.\n`,
        );
      }),
    ),
  ),
);

const pairingDenyCommand = Command.make("deny", {
  ...authLocationFlags,
  id: pendingIdArgument,
}).pipe(
  Command.withDescription("Refuse the device waiting on a pairing token and revoke the token."),
  Command.withHandler((flags) =>
    runWithEnvironmentAuth(flags, (environmentAuth) =>
      Effect.gen(function* () {
        const denied = yield* changeAccess({
          viaServer: (client) =>
            client.auth
              .revokePairingLink({ headers: {}, payload: { id: flags.id } })
              .pipe(Effect.map((result) => result.revoked)),
          locally: environmentAuth.revokePairingLink(flags.id),
        });
        yield* Console.log(
          denied
            ? `Denied ${flags.id} and revoked its pairing token.\n`
            : `No active pairing credential found for ${flags.id}.\n`,
        );
      }),
    ),
  ),
);

const pairingCommand = Command.make("pairing").pipe(
  Command.withDescription("Manage one-time client pairing tokens and the devices waiting on them."),
  Command.withSubcommands([
    pairingCreateCommand,
    pairingListCommand,
    pairingRevokeCommand,
    pairingListPendingCommand,
    pairingApproveCommand,
    pairingDenyCommand,
  ]),
);

const connectDeviceListCommand = Command.make("list", {
  ...authLocationFlags,
  json: jsonFlag,
}).pipe(
  Command.withDescription(
    "List T3 Connect devices waiting for approval and those already trusted.",
  ),
  Command.withHandler((flags) =>
    runWithEnvironmentAuth(
      flags,
      (environmentAuth) =>
        Effect.gen(function* () {
          const waiting = (yield* environmentAuth.listPairingLinks()).flatMap((link) =>
            link.connectDeviceRequest ? [link.connectDeviceRequest] : [],
          );
          const trusted = yield* environmentAuth.listConnectDevices();
          yield* Console.log(formatConnectDeviceList({ waiting, trusted }, { json: flags.json }));
        }),
      { quietLogs: flags.json },
    ),
  ),
);

const verificationCodeArgument = Argument.String("code").pipe(
  Argument.withDescription("The code the device shows, such as `K7QM-2XFD`."),
);

const connectDeviceApproveCommand = Command.make("approve", {
  ...authLocationFlags,
  code: verificationCodeArgument,
}).pipe(
  Command.withDescription("Approve the waiting T3 Connect device that shows this code."),
  Command.withHandler((flags) =>
    runWithEnvironmentAuth(flags, (environmentAuth) =>
      Effect.gen(function* () {
        const [pairingLinkId, ...others] = yield* environmentAuth.connectRequestsShowingCode(
          flags.code,
        );
        // Two waiting devices that share a code are ambiguous; approve neither.
        const approved =
          pairingLinkId !== undefined &&
          others.length === 0 &&
          (yield* changeAccess({
            viaServer: (client) =>
              client.auth
                .approveConnectDevice({ headers: {}, payload: { pairingLinkId } })
                .pipe(Effect.map((result) => result.approved)),
            locally: environmentAuth
              .approveConnectDevice(pairingLinkId)
              .pipe(Effect.tap(AuditLog.notePairingApprovedLocally(pairingLinkId))),
          }));
        yield* Console.log(
          approved
            ? `Approved ${flags.code}. The device connects on its next try.\n`
            : `No device waiting for approval shows ${flags.code}.\n`,
        );
      }),
    ),
  ),
);

const connectDeviceRevokeCommand = Command.make("revoke", {
  ...authLocationFlags,
  code: verificationCodeArgument,
}).pipe(
  Command.withDescription("Stop trusting a T3 Connect device and end its sessions."),
  Command.withHandler((flags) =>
    runWithEnvironmentAuth(flags, (environmentAuth) =>
      Effect.gen(function* () {
        const [device, ...others] = yield* environmentAuth.connectDevicesShowingCode(flags.code);
        if (device === undefined) {
          return yield* Console.log(`No trusted device shows ${flags.code}.\n`);
        }
        if (others.length > 0) {
          return yield* Console.log(
            `More than one trusted device shows ${flags.code}; revoke it from a client.\n`,
          );
        }
        const { proofKeyThumbprint } = device;
        yield* changeAccess({
          viaServer: (client) =>
            client.auth
              .revokeConnectDevice({ headers: {}, payload: { proofKeyThumbprint } })
              .pipe(Effect.map((result) => result.revoked)),
          locally: environmentAuth.revokeConnectDevice(proofKeyThumbprint),
        });
        yield* Console.log(
          `Revoked ${flags.code}. If approval for new devices is off, it can connect again on its own.\n`,
        );
      }),
    ),
  ),
);

const connectDeviceCommand = Command.make("connect-device").pipe(
  Command.withDescription("Approve and revoke devices that reach this host through T3 Connect."),
  Command.withSubcommands([
    connectDeviceListCommand,
    connectDeviceApproveCommand,
    connectDeviceRevokeCommand,
  ]),
);

const sessionIssueCommand = Command.make("issue", {
  ...authLocationFlags,
  scopes: authScopesFlag(AuthStandardClientScopes),
  ttl: ttlFlag,
  label: labelFlag,
  subject: subjectFlag,
  tokenOnly: tokenOnlyFlag,
  json: jsonFlag,
}).pipe(
  Command.withDescription("Issue a scoped bearer access token for headless or remote clients."),
  Command.withHandler((flags) =>
    runWithEnvironmentAuth(
      flags,
      (environmentAuth) =>
        Effect.gen(function* () {
          const issued = yield* environmentAuth.issueSession({
            scopes: flags.scopes,
            ...(Option.isSome(flags.ttl) ? { ttl: flags.ttl.value } : {}),
            ...(Option.isSome(flags.label) ? { label: flags.label.value } : {}),
            ...(Option.isSome(flags.subject) ? { subject: flags.subject.value } : {}),
          });
          yield* Console.log(
            formatIssuedSession(issued, {
              json: flags.json,
              tokenOnly: flags.tokenOnly,
            }),
          );
        }),
      {
        quietLogs: flags.json || flags.tokenOnly,
      },
    ),
  ),
);

const sessionListCommand = Command.make("list", {
  ...authLocationFlags,
  json: jsonFlag,
}).pipe(
  Command.withDescription("List active sessions without revealing bearer tokens."),
  Command.withHandler((flags) =>
    runWithEnvironmentAuth(
      flags,
      (environmentAuth) =>
        Effect.gen(function* () {
          const sessions = yield* environmentAuth.listSessions();
          yield* Console.log(formatSessionList(sessions, { json: flags.json }));
        }),
      {
        quietLogs: flags.json,
      },
    ),
  ),
);

const sessionRevokeCommand = Command.make("revoke", {
  ...authLocationFlags,
  sessionId: Argument.String("session-id").pipe(
    Argument.withDescription("Session id to revoke."),
    Argument.withSchema(AuthSessionId),
  ),
}).pipe(
  Command.withDescription(
    "Revoke an active session. A T3 Connect device's session takes the device's trust and other sessions with it; if approval for new devices is off, the device can connect again on its own.",
  ),
  Command.withHandler((flags) =>
    runWithEnvironmentAuth(flags, (environmentAuth) =>
      Effect.gen(function* () {
        const revoked = yield* changeAccess({
          viaServer: (client) =>
            client.auth
              .revokeClient({ headers: {}, payload: { sessionId: flags.sessionId } })
              .pipe(Effect.map((result) => result.revoked)),
          locally: environmentAuth.revokeClient(flags.sessionId),
        });
        yield* Console.log(
          revoked
            ? `Revoked session ${flags.sessionId}.\n`
            : `No active session found for ${flags.sessionId}.\n`,
        );
      }),
    ),
  ),
);

const sessionCommand = Command.make("session").pipe(
  Command.withDescription("Manage bearer sessions."),
  Command.withSubcommands([sessionIssueCommand, sessionListCommand, sessionRevokeCommand]),
);

/** These commands update the local secret store even when the server is stopped. */
const runWithRemoteMcpTokens = Effect.fn("auth.runWithRemoteMcpTokens")(function* <A, E, R>(
  flags: CliAuthLocationFlags,
  run: Effect.Effect<A, E, R>,
) {
  const logLevel = yield* GlobalFlag.LogLevel;
  const config = yield* resolveCliAuthConfig(flags, logLevel, { quietLogs: true });
  return yield* run.pipe(
    Effect.provide(
      Layer.merge(
        ServerSecretStore.layer.pipe(Layer.provide(ServerConfig.layer(config))),
        AuditLog.layerAtDatabase(config.dbPath),
      ),
    ),
  );
});

const mcpTokenCreateCommand = Command.make("create", {
  ...authLocationFlags,
  label: Flag.String("label").pipe(
    Flag.withDescription("Name of the client that will use the token, such as `laptop-claude`."),
  ),
  access: Flag.Literals("access", AuthMcpClientAccess.literals).pipe(
    Flag.withDescription(
      "What the token may do: `read-only`, or the broadest runtime mode threads it starts or steers may use.",
    ),
  ),
}).pipe(
  Command.withDescription(
    "Create a bearer token for /mcp, accepted while remote MCP is on (Settings or T3CODE_REMOTE_MCP). The token is printed once.",
  ),
  Command.withHandler((flags) =>
    runWithRemoteMcpTokens(
      flags,
      Effect.gen(function* () {
        const { record, token } = yield* RemoteMcpTokens.create({
          label: flags.label,
          access: flags.access,
        });
        yield* Console.log(
          `Created remote MCP token ${record.id} (${record.label}, ${record.access}).\n` +
            "Copy it now: it is not shown again, and CMDeck keeps only a hash of it.\n\n" +
            `${token}\n`,
        );
      }),
    ),
  ),
);

const mcpTokenListCommand = Command.make("list", authLocationFlags).pipe(
  Command.withDescription("List remote MCP tokens without revealing them."),
  Command.withHandler((flags) =>
    runWithRemoteMcpTokens(
      flags,
      Effect.gen(function* () {
        const tokens = yield* RemoteMcpTokens.list();
        const rows = tokens.map(({ id, access, createdAt, label }) =>
          [id, access, createdAt, label].join("  "),
        );
        yield* Console.log(rows.length === 0 ? "No remote MCP tokens.\n" : `${rows.join("\n")}\n`);
      }),
    ),
  ),
);

const mcpTokenRevokeCommand = Command.make("revoke", {
  ...authLocationFlags,
  id: Argument.String("id").pipe(Argument.withDescription("Token id from `list`.")),
}).pipe(
  Command.withDescription(
    "Revoke a remote MCP token and close its open requests within a few seconds.",
  ),
  Command.withHandler((flags) =>
    runWithRemoteMcpTokens(
      flags,
      Effect.gen(function* () {
        const revoked = yield* RemoteMcpTokens.revoke(flags.id);
        yield* Console.log(
          revoked
            ? `Revoked remote MCP token ${flags.id}.\n`
            : `No remote MCP token found for ${flags.id}.\n`,
        );
      }),
    ),
  ),
);

const mcpTokenCommand = Command.make("mcp-token").pipe(
  Command.withDescription(
    "Manage bearer tokens for MCP clients that reach /mcp over Tailscale or your own tunnel.",
  ),
  Command.withSubcommands([mcpTokenCreateCommand, mcpTokenListCommand, mcpTokenRevokeCommand]),
);

export const authCommand = Command.make("auth").pipe(
  Command.withDescription("Manage the local auth control plane for headless deployments."),
  Command.withSubcommands([pairingCommand, sessionCommand, connectDeviceCommand, mcpTokenCommand]),
);
