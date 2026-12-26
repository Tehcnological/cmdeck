// Fork-only (WI-3.11). A browser adds or drops its push subscription over HTTP, so the server binds
// it to the session the request authenticates as; a WebSocket RPC handler cannot see that session.
import { AuthOrchestrationReadScope } from "@t3tools/contracts/auth";
import {
  WEB_PUSH_SUBSCRIPTION_PATH,
  WebPushSubscriptionInput,
  WebPushUnsubscribeInput,
} from "@t3tools/contracts/fork";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

import * as EnvironmentAuth from "../../auth/EnvironmentAuth.ts";
import {
  classifyRequestTransport,
  transportAllowedByPolicy,
} from "../../auth/transportSecurity.ts";
import * as ServerSettings from "../../serverSettings.ts";
import { WebPush } from "./WebPush.ts";

const NO_STORE = { "cache-control": "no-store" };
const status = (code: number) => HttpServerResponse.empty({ status: code, headers: NO_STORE });

/** The caller's session id, or the response that refuses it. */
const callerSession = Effect.gen(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const settings = yield* (yield* ServerSettings.ServerSettingsService).getSettings.pipe(
    Effect.orDie,
  );
  if (
    !transportAllowedByPolicy(classifyRequestTransport(request), settings.remoteTransportPolicy)
  ) {
    return { refused: status(403) } as const;
  }
  const auth = yield* EnvironmentAuth.EnvironmentAuth;
  const session = yield* auth.authenticateHttpRequest(request).pipe(Effect.option);
  if (Option.isNone(session)) return { refused: status(401) } as const;
  if (!session.value.scopes.includes(AuthOrchestrationReadScope)) {
    return { refused: status(403) } as const;
  }
  return { sessionId: session.value.sessionId } as const;
});

const subscribeRoute = HttpRouter.add(
  "POST",
  WEB_PUSH_SUBSCRIPTION_PATH,
  Effect.gen(function* () {
    const caller = yield* callerSession;
    if ("refused" in caller) return caller.refused;
    const input = yield* HttpServerRequest.schemaBodyJson(WebPushSubscriptionInput).pipe(
      Effect.option,
    );
    if (Option.isNone(input)) return status(400);
    const added = yield* (yield* WebPush).subscribe(caller.sessionId, input.value);
    // Off, or an endpoint that is not a known push service.
    return status(added ? 204 : 409);
  }).pipe(Effect.catchTags({ WebPushError: () => Effect.succeed(status(500)) })),
);

const unsubscribeRoute = HttpRouter.add(
  "DELETE",
  WEB_PUSH_SUBSCRIPTION_PATH,
  Effect.gen(function* () {
    const caller = yield* callerSession;
    if ("refused" in caller) return caller.refused;
    const input = yield* HttpServerRequest.schemaBodyJson(WebPushUnsubscribeInput).pipe(
      Effect.option,
    );
    if (Option.isNone(input)) return status(400);
    yield* (yield* WebPush).unsubscribe(caller.sessionId, input.value.endpoint);
    return status(204);
  }).pipe(Effect.catchTags({ WebPushError: () => Effect.succeed(status(500)) })),
);

export const routeLayer = Layer.mergeAll(subscribeRoute, unsubscribeRoute);
