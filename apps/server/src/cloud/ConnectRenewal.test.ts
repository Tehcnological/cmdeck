import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

import * as ConnectRenewal from "../auth/ConnectRenewal.ts";
import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as AccountSignIn from "./AccountSignIn.ts";
import { CLOUD_LINKED_USER_ID, RELAY_URL_SECRET } from "./config.ts";
import * as CloudConnectRenewal from "./ConnectRenewal.ts";
import * as ManagedEndpointRuntime from "./ManagedEndpointRuntime.ts";

const DEVICE = "device-key";
const bytes = (text: string) => new TextEncoder().encode(text);

it.effect("refuses T3 Connect renewal at the boundary without contacting the relay", () => {
  let outbound = 0;
  const layer = CloudConnectRenewal.layer.pipe(
    Layer.provideMerge(EnvironmentAuth.layer),
    Layer.provide([
      ManagedPolicy.layerTest(),
      SqlitePersistence.layerMemory,
      ServerEnvironment.layerIdentity,
      Layer.succeed(ManagedEndpointRuntime.CloudManagedEndpointRuntime, {
        applyConfig: () => Effect.die("unused"),
        readinessChanged: Stream.never,
        recoveryRequests: Stream.never,
        requestRecovery: () => Effect.void,
        restartConnector: () => Effect.succeed(false),
        tunnelConnected: Stream.never,
        tunnelWanted: Stream.never,
        withLinkStateLock: (effect) => effect,
        inspectConnector: Effect.succeed({
          pid: 1,
          readyConnections: 4,
          hostname: null,
          origin: null,
          protocol: null,
          connectedOrConfiguredAt: Effect.succeed(0),
          tunnelChanged: Effect.succeed(false),
        }),
      }),
      Layer.succeed(AccountSignIn.AccountSignIn, {
        verify: () =>
          Effect.sync(() => {
            outbound += 1;
            return Option.some({ accountId: "user-1", signInId: "sign-in-1" });
          }),
      }),
      Layer.succeed(
        HttpClient.HttpClient,
        HttpClient.make((request) =>
          Effect.sync(() => {
            outbound += 1;
            return HttpClientResponse.fromWeb(request, new Response("", { status: 504 }));
          }),
        ),
      ),
    ]),
    Layer.provideMerge([ServerSecretStore.layer, ServerSettings.ServerSettingsService.layerTest()]),
    Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-connect-renewal-" })),
    Layer.provide([NodeServices.layer, NodeCrypto.layer]),
  );

  return Effect.gen(function* () {
    const auth = yield* EnvironmentAuth.EnvironmentAuth;
    const secrets = yield* ServerSecretStore.ServerSecretStore;
    const { renew } = yield* ConnectRenewal.ConnectRenewal;
    yield* secrets.set(CLOUD_LINKED_USER_ID, bytes("user-1"));
    yield* secrets.set(RELAY_URL_SECRET, bytes("https://relay.example.test"));

    const { credential } = yield* auth.issueConnectCredential({
      proofKeyThumbprint: DEVICE,
      requireApproval: false,
    });
    const now = yield* Effect.clockWith((clock) => clock.currentTimeMillis);
    const issued = yield* auth.exchangeBootstrapCredentialForAccessToken(
      credential,
      undefined,
      { deviceType: "mobile" },
      {
        proofKeyThumbprint: DEVICE,
        connectApproval: { approvedAt: now, signInId: "sign-in-1" },
      },
    );

    const renewed = yield* renew({
      accessToken: issued.access_token,
      accountToken: "live",
      proofKeyThumbprint: DEVICE,
      consumeProof: Effect.void,
      requestMetadata: { deviceType: "mobile" },
    }).pipe(Effect.option);

    expect(renewed).toEqual(Option.none());
    expect(outbound).toBe(0);
  }).pipe(Effect.provide(layer));
});
