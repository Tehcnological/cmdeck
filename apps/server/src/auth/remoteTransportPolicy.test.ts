// oxlint-disable t3code/no-mock-soup-in-tests -- Isolated unit tests for global remoteTransportPolicy HTTP/WS enforcement.
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { AuthOrchestrationReadScope, AuthTerminalOperateScope } from "@t3tools/contracts/auth";
import { AuthSessionId } from "@t3tools/contracts/baseSchemas";
import { EnvironmentHttpApi } from "@t3tools/contracts/environmentHttp";
import { REMOTE_TRANSPORT_NOT_ALLOWED_CODE } from "@t3tools/contracts/fork/transportPolicy";
import {
  PEER_LINK_THREAD_HISTORY_ROUTE,
  PEER_LINK_THREAD_ITEM_ROUTE,
  PEER_LINK_THREAD_STREAM_ROUTE,
} from "@t3tools/contracts/peerLink";
import { SPEECH_STREAM_PATH } from "@t3tools/contracts/speech";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Etag from "effect/http/Etag";
import * as HttpPlatform from "effect/http/HttpPlatform";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";

import * as AssetSigner from "../assets/AssetSigner.ts";
import * as CloudLink from "../cloud/CloudLink.ts";
import * as ServerConfig from "../config.ts";
import * as DeviceHubProxy from "../device/DeviceHubProxy.ts";
import * as DeviceService from "../device/DeviceService.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as CloudflareAccess from "../fork/cloudflareAccess/CloudflareAccess.ts";
import * as ForkLayer from "../fork/ForkLayer.ts";
import * as WebPush from "../fork/webPush/WebPush.ts";
import * as ServerHttp from "../http.ts";
import * as McpHttpServer from "../mcp/McpHttpServer.ts";
import * as McpSessionRegistry from "../mcp/McpSessionRegistry.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as PeerClientPairing from "../peer/PeerClientPairing.ts";
import * as PeerClientPairingHttp from "../peer/http.ts";
import * as LinkThreadHttp from "../peer/linkThreadHttp.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as PreviewTunnel from "../preview/PreviewTunnel.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as SpeechService from "../speech/SpeechService.ts";
import { speechStreamRouteLayer } from "../speech/stream.ts";
import * as EnvironmentAuth from "./EnvironmentAuth.ts";
import * as AuthHttp from "./http.ts";
import * as McpOAuth from "./McpOAuth.ts";
import * as McpOAuthHttp from "./mcpOAuthHttp.ts";
import * as ServerSecretStore from "./ServerSecretStore.ts";

const expectTransportRefused = async (response: Response) => {
  expect(response.status).toBe(403);
  const body = (await response.json()) as { code?: string };
  expect(body.code).toBe(REMOTE_TRANSPORT_NOT_ALLOWED_CODE);
};

it("enforces remoteTransportPolicy centrally in global HTTP middleware with minimal webhook/guest allowlist", async () => {
  const reached: Array<string> = [];
  const register = (method: "GET" | "POST", path: HttpRouter.PathInput) =>
    HttpRouter.add(
      method,
      path,
      Effect.sync(() => {
        reached.push(`${method} ${path}`);
        return HttpServerResponse.text("ok", { status: 200 });
      }),
    );

  const routes = Layer.mergeAll(
    register("POST", "/mcp"),
    register("POST", "/oauth/mcp/register"),
    register("GET", "/.well-known/oauth-protected-resource"),
    register("GET", PEER_LINK_THREAD_STREAM_ROUTE),
    register("POST", "/api/peer-link/client-pairing"),
    register("GET", "/api/preview/tunnel"),
    register("GET", "/api/device-hub/api/devices"),
    register("GET", SPEECH_STREAM_PATH),
    register("GET", "/api/assets/session/file"),
    register("POST", "/api/attachments/upload/token"),
    register("POST", "/api/hooks/task-1/secret-token"),
    register("GET", "/api/guest/session"),
  );

  const app = Layer.merge(routes, ForkLayer.layerHttpMiddleware).pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        Layer.mock(CloudflareAccess.CloudflareAccess)({ admits: () => Effect.succeed(true) }),
        Layer.mock(EnvironmentAuth.EnvironmentAuth)({}),
        Layer.mock(WebPush.WebPush)({}),
        ServerSettings.layerTest({ remoteTransportPolicy: "private-e2ee-only" }),
      ),
    ),
  );
  const { handler, dispose } = HttpRouter.toWebHandler(app, { disableLogger: true });
  try {
    // Non-private (web handler has no loopback remoteAddress, and cf-connecting-ip marks a tunnel)
    for (const [method, path] of [
      ["POST", "/mcp"],
      ["POST", "/oauth/mcp/register"],
      ["GET", "/.well-known/oauth-protected-resource"],
      ["GET", `${PEER_LINK_THREAD_STREAM_ROUTE}?thread=t1`],
      ["POST", "/api/peer-link/client-pairing"],
      ["GET", "/api/preview/tunnel?port=1234"],
      ["GET", "/api/device-hub/api/devices"],
      ["GET", SPEECH_STREAM_PATH],
      ["GET", "/api/assets/session/file"],
      ["POST", "/api/attachments/upload/token"],
      ["POST", "/api/hooks/../mcp"],
      ["POST", "/api/guest/../mcp"],
    ] as const) {
      const response = await handler(
        new Request(`http://192.168.4.176:3783${path}`, {
          method,
          headers: { "cf-connecting-ip": "203.0.113.9" },
        }),
      );
      await expectTransportRefused(response);
    }
    expect(reached).toEqual([]);

    // Explicit minimal allowlist: external webhooks and guest share routes stay reachable.
    const webhook = await handler(
      new Request("http://192.168.4.176:3783/api/hooks/task-1/secret-token", {
        method: "POST",
        headers: { "cf-connecting-ip": "203.0.113.9" },
      }),
    );
    expect(webhook.status).toBe(200);

    const guest = await handler(
      new Request("http://192.168.4.176:3783/api/guest/session", {
        method: "GET",
        headers: { "cf-connecting-ip": "203.0.113.9" },
      }),
    );
    expect(guest.status).toBe(200);
    expect(reached).toEqual(["POST /api/hooks/task-1/secret-token", "GET /api/guest/session"]);
  } finally {
    await dispose();
  }
});

it.effect(
  "enforces remoteTransportPolicy on individual MCP, OAuth, peer, media, tunnel, device-hub, speech, asset, and upload routes",
  () =>
    Effect.gen(function* () {
      const layerNode = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer);
      const layerConfig = ServerConfig.layerTest(process.cwd(), {
        prefix: "t3-remote-transport-policy-",
      }).pipe(Layer.provide(layerNode));
      const layerSettings = ServerSettings.layerTest({
        remoteTransportPolicy: "private-e2ee-only",
        e2eeMode: "off",
        linkedEnvironmentsEnabled: true,
      });
      const layerSecretStore = ServerSecretStore.layer.pipe(
        Layer.provide(layerConfig),
        Layer.provide(layerNode),
      );
      const layerEnvAuth = EnvironmentAuth.layer.pipe(
        Layer.provide(ManagedPolicy.layerTest()),
        Layer.provide(Sqlite.layerMemory),
        Layer.provideMerge(layerSecretStore),
        Layer.provideMerge(ServerEnvironment.layerIdentity),
        Layer.provide(layerConfig),
        Layer.provide(layerNode),
      );
      const layerHttpPlatform = HttpPlatform.layer.pipe(
        Layer.provideMerge(layerNode),
        Layer.provideMerge(Etag.layerWeak),
      );

      // 1. Asset and attachment upload routes (http.ts)
      const assetApp = HttpRouter.toWebHandler(
        Layer.mergeAll(ServerHttp.layerAssetRoute, ServerHttp.layerAttachmentUploadRoute).pipe(
          Layer.provideMerge(layerSettings),
          Layer.provideMerge(
            AssetSigner.layer.pipe(Layer.provide(layerSecretStore), Layer.provide(layerNode)),
          ),
          Layer.provideMerge(layerConfig),
          Layer.provideMerge(layerHttpPlatform),
        ),
        { disableLogger: true },
      );
      const emptyCtx = Context.empty() as never;
      try {
        yield* Effect.promise(async () => {
          await expectTransportRefused(
            await assetApp.handler(
              new Request("http://192.168.4.176:3783/api/assets/s/f"),
              emptyCtx,
            ),
          );
          await expectTransportRefused(
            await assetApp.handler(
              new Request("http://192.168.4.176:3783/api/attachments/upload/tok", {
                method: "POST",
              }),
              emptyCtx,
            ),
          );
        });
      } finally {
        yield* Effect.promise(() => assetApp.dispose());
      }

      // 2. authenticateMediaRequest (auth/http.ts), PreviewTunnel, DeviceHubProxy
      const mediaRoute = HttpRouter.add(
        "GET",
        "/test/media",
        Effect.gen(function* () {
          yield* AuthHttp.authenticateMediaRequest(AuthOrchestrationReadScope);
          return HttpServerResponse.text("ok");
        }),
      );
      const mediaApp = HttpRouter.toWebHandler(
        Layer.mergeAll(mediaRoute, PreviewTunnel.routeLayer, DeviceHubProxy.layer).pipe(
          Layer.provideMerge(layerSettings),
          Layer.provideMerge(layerEnvAuth),
          Layer.provideMerge(PreviewTunnel.layer.pipe(Layer.provide(layerSettings))),
          Layer.provideMerge(
            Layer.mock(DeviceService.DeviceService)({
              currentReadiness: () => Effect.succeed(null),
            }),
          ),
          Layer.provideMerge(layerConfig),
          Layer.provideMerge(layerHttpPlatform),
        ),
        { disableLogger: true },
      );
      try {
        yield* Effect.promise(async () => {
          await expectTransportRefused(
            await mediaApp.handler(new Request("http://192.168.4.176:3783/test/media"), emptyCtx),
          );
          await expectTransportRefused(
            await mediaApp.handler(
              new Request("http://192.168.4.176:3783/api/preview/tunnel?port=1234", {
                headers: { upgrade: "websocket" },
              }),
              emptyCtx,
            ),
          );
          await expectTransportRefused(
            await mediaApp.handler(
              new Request("http://192.168.4.176:3783/api/device-hub/api/devices"),
              emptyCtx,
            ),
          );
        });
      } finally {
        yield* Effect.promise(() => mediaApp.dispose());
      }

      // 3. MCP OAuth + PeerClientPairing (mcpOAuthHttp.ts, peer/http.ts)
      class PolicyTestApi extends HttpApi.make("environment")
        .add(EnvironmentHttpApi.groups.mcpOAuth)
        .add(EnvironmentHttpApi.groups.peerLink) {}
      const apiApp = HttpRouter.toWebHandler(
        HttpApiBuilder.layer(PolicyTestApi).pipe(
          Layer.provide(
            McpOAuthHttp.layer.pipe(
              Layer.provide(McpOAuth.layer),
              Layer.provide(
                Layer.mock(CloudLink.CloudLink)({
                  linkState: () =>
                    Effect.succeed({
                      linked: false,
                      cloudUserId: null,
                      relayUrl: null,
                      relayIssuer: null,
                      publishAgentActivity: false,
                    }),
                }),
              ),
            ),
          ),
          Layer.provide(
            PeerClientPairingHttp.layer.pipe(Layer.provide(PeerClientPairing.layerIssuer)),
          ),
          Layer.provide(ServerHttp.layerApiBodyLimit),
          Layer.provideMerge(layerSettings),
          Layer.provideMerge(layerEnvAuth),
          Layer.provideMerge(layerConfig),
          Layer.provideMerge(layerHttpPlatform),
        ),
        { disableLogger: true },
      );
      try {
        yield* Effect.promise(async () => {
          await expectTransportRefused(
            await apiApp.handler(
              new Request("http://192.168.4.176:3783/.well-known/oauth-protected-resource"),
            ),
          );
          await expectTransportRefused(
            await apiApp.handler(
              new Request("http://192.168.4.176:3783/oauth/mcp/register", {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({
                  client_name: "test",
                  redirect_uris: ["http://localhost/cb"],
                }),
              }),
            ),
          );
          await expectTransportRefused(
            await apiApp.handler(
              new Request("http://192.168.4.176:3783/api/peer-link/client-pairing", {
                method: "POST",
                headers: { "content-type": "application/json", authorization: "Bearer test" },
                body: JSON.stringify({
                  scopes: [AuthOrchestrationReadScope],
                  clientLabel: "test-peer",
                }),
              }),
            ),
          );
        });
      } finally {
        yield* Effect.promise(() => apiApp.dispose());
      }

      // 4. Peer thread HTTP routes (peer/linkThreadHttp.ts)
      const peerThreadApp = HttpRouter.toWebHandler(
        LinkThreadHttp.layer.pipe(
          Layer.provideMerge(layerSettings),
          Layer.provideMerge(layerEnvAuth),
          Layer.provideMerge(Layer.mock(ThreadManagement.ThreadManagementService)({})),
          Layer.provideMerge(layerHttpPlatform),
        ),
        { disableLogger: true },
      );
      try {
        yield* Effect.promise(async () => {
          for (const path of [
            `${PEER_LINK_THREAD_STREAM_ROUTE}?thread=t1`,
            `${PEER_LINK_THREAD_HISTORY_ROUTE}?thread=t1&cursor=c`,
            `${PEER_LINK_THREAD_ITEM_ROUTE}?thread=t1&item=i`,
          ]) {
            await expectTransportRefused(
              await peerThreadApp.handler(
                new Request(`http://192.168.4.176:3783${path}`, {
                  headers: { authorization: "Bearer peer-tok" },
                }),
                emptyCtx,
              ),
            );
          }
        });
      } finally {
        yield* Effect.promise(() => peerThreadApp.dispose());
      }

      // 5. Speech stream route (speech/stream.ts)
      const speechApp = HttpRouter.toWebHandler(
        speechStreamRouteLayer.pipe(
          Layer.provideMerge(layerSettings),
          Layer.provideMerge(
            Layer.mock(EnvironmentAuth.EnvironmentAuth)({
              authenticateWebSocketUpgrade: () =>
                Effect.succeed({
                  sessionId: AuthSessionId.make("sess-1"),
                  subject: "browser",
                  method: "browser-session-cookie" as const,
                  scopes: [AuthOrchestrationReadScope, AuthTerminalOperateScope],
                }),
            }),
          ),
          Layer.provideMerge(Layer.mock(SpeechService.SpeechService)({})),
          Layer.provideMerge(layerHttpPlatform),
        ),
        { disableLogger: true },
      );
      try {
        yield* Effect.promise(async () => {
          await expectTransportRefused(
            await speechApp.handler(new Request(`http://192.168.4.176:3783${SPEECH_STREAM_PATH}`)),
          );
        });
      } finally {
        yield* Effect.promise(() => speechApp.dispose());
      }

      // 6. MCP HTTP endpoint (/mcp) (mcp/McpHttpServer.ts)
      const mcpApp = HttpRouter.toWebHandler(
        McpHttpServer.layerMcpTransport(Layer.empty).pipe(
          Layer.provideMerge(layerSettings),
          Layer.provideMerge(
            Layer.mock(McpSessionRegistry.McpSessionRegistry)({
              resolve: () => Effect.undefined,
            }),
          ),
          Layer.provideMerge(layerConfig),
          Layer.provideMerge(layerHttpPlatform),
        ),
        { disableLogger: true },
      );
      try {
        yield* Effect.promise(async () => {
          await expectTransportRefused(
            await mcpApp.handler(
              new Request("http://192.168.4.176:3783/mcp", {
                method: "POST",
                headers: {
                  "content-type": "application/json",
                  authorization: "Bearer t3mcp_test",
                },
                body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
              }),
            ),
          );
        });
      } finally {
        yield* Effect.promise(() => mcpApp.dispose());
      }
    }),
);
