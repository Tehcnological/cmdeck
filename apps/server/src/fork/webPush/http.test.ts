import { describe, expect, it } from "@effect/vitest";
import { AuthOrchestrationReadScope } from "@t3tools/contracts/auth";
import { AuthSessionId } from "@t3tools/contracts/baseSchemas";
import { WEB_PUSH_SUBSCRIPTION_PATH, type WebPushSubscriptionInput } from "@t3tools/contracts/fork";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as HttpRouter from "effect/http/HttpRouter";

import * as EnvironmentAuth from "../../auth/EnvironmentAuth.ts";
import * as ServerSettings from "../../serverSettings.ts";
import * as CloudflareAccess from "../cloudflareAccess/CloudflareAccess.ts";
import * as ForkLayer from "../ForkLayer.ts";
import { WebPush } from "./WebPush.ts";

const URL_BASE = `https://t3.example.com${WEB_PUSH_SUBSCRIPTION_PATH}`;
const subscription = {
  endpoint: "https://web.push.apple.com/abc",
  keys: { p256dh: "BCVxsr7N_eNgVRqvHtD0zTZs", auth: "BTBZMqHH6r4Tts7J_aSIgg" },
};

const app = () => {
  const subscribed: Array<{ sessionId: string; input: WebPushSubscriptionInput }> = [];
  const unsubscribed: Array<{ sessionId: string; endpoint: string }> = [];
  // The fork's HTTP seam, as server.ts provides it, so the route is proven registered there.
  const layer = ForkLayer.layerHttpMiddleware.pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        Layer.mock(CloudflareAccess.CloudflareAccess)({ admits: () => Effect.succeed(true) }),
        Layer.mock(EnvironmentAuth.EnvironmentAuth)({
          authenticateHttpRequest: (request) => {
            const token = request.headers.authorization;
            if (token === undefined) {
              return Effect.fail(new EnvironmentAuth.ServerAuthMissingCredentialError({}));
            }
            return Effect.succeed({
              sessionId: AuthSessionId.make(token === "Bearer narrow" ? "narrow" : "phone"),
              subject: "browser",
              method: "bearer-access-token" as const,
              scopes: token === "Bearer narrow" ? [] : [AuthOrchestrationReadScope],
            });
          },
        }),
        Layer.mock(WebPush)({
          subscribe: (sessionId, input) =>
            Effect.sync(() => {
              subscribed.push({ sessionId, input });
              return input.endpoint.startsWith("https://web.push.apple.com/");
            }),
          unsubscribe: (sessionId, endpoint) =>
            Effect.sync(() => void unsubscribed.push({ sessionId, endpoint })),
        }),
        ServerSettings.layerTest(),
      ),
    ),
  );
  return { ...HttpRouter.toWebHandler(layer, { disableLogger: true }), subscribed, unsubscribed };
};

const send = (
  handler: (request: Request) => Promise<Response>,
  method: string,
  body: unknown,
  token?: string,
) =>
  handler(
    new Request(URL_BASE, {
      method,
      headers: {
        "content-type": "application/json",
        ...(token === undefined ? {} : { authorization: token }),
      },
      body: JSON.stringify(body),
    }),
  );

describe("Web Push subscription route", () => {
  it("binds a subscription to the session the request authenticates as", async () => {
    const { handler, dispose, subscribed, unsubscribed } = app();
    try {
      expect((await send(handler, "POST", subscription, "Bearer phone")).status).toBe(204);
      expect(subscribed).toEqual([{ sessionId: "phone", input: subscription }]);
      const endpoint = subscription.endpoint;
      expect((await send(handler, "DELETE", { endpoint }, "Bearer phone")).status).toBe(204);
      expect(unsubscribed).toEqual([{ sessionId: "phone", endpoint }]);
    } finally {
      await dispose();
    }
  });

  it("refuses callers without a session or without read access, before reading the body", async () => {
    const { handler, dispose, subscribed } = app();
    try {
      expect((await send(handler, "POST", subscription)).status).toBe(401);
      expect((await send(handler, "POST", subscription, "Bearer narrow")).status).toBe(403);
      expect(subscribed).toEqual([]);
    } finally {
      await dispose();
    }
  });

  it("answers 400 for a malformed subscription and 409 for one the service refuses", async () => {
    const { handler, dispose } = app();
    try {
      const plainHttp = { ...subscription, endpoint: "http://web.push.apple.com/abc" };
      expect((await send(handler, "POST", plainHttp, "Bearer phone")).status).toBe(400);
      const other = { ...subscription, endpoint: "https://push.example.com/abc" };
      expect((await send(handler, "POST", other, "Bearer phone")).status).toBe(409);
    } finally {
      await dispose();
    }
  });
});
