// Fork-only (WI-3.11). Web Push as a notification channel: VAPID keys in the secret store,
// subscriptions bound to the auth session that made them, payloads carrying no message text.
import {
  WEB_PUSH_CHANNEL_KIND,
  WebPushError,
  type WebPushStatus,
  type WebPushSubscriptionInput,
} from "@t3tools/contracts/fork";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";

import * as BackgroundPolicy from "../../background/BackgroundPolicy.ts";
import * as AuditLog from "../audit/AuditLog.ts";
import {
  needsInputRequestId,
  type NotificationChannelDriver,
  NotificationDeliveryError,
  type NotificationMessage,
  Notifications,
} from "../notifications/Notifications.ts";
import { ServerSecretStore } from "../secrets/EncryptedSecretStore.ts";
import { encryptPayload, generateVapidKeys, vapidAuthorization } from "./encryption.ts";
import { anyFocused, decide, STILL_WAITING_MS, THREAD_COOLDOWN_MS } from "./policy.ts";

const KEYS_SECRET = "web-push-vapid";
/** RFC 8292 asks for a contact; this names the software, never the user. */
const SUBJECT = "https://github.com/Tehcnological/cmdeck";
const PUSH_TTL_SECONDS = 24 * 60 * 60;
const SEND_CONCURRENCY = 4;

/** Apple, Google, Mozilla and Microsoft push services; anything else would let a caller aim the server at its LAN. */
const PUSH_SERVICE_HOSTS = [
  /(^|\.)push\.apple\.com$/,
  /^fcm\.googleapis\.com$/,
  /(^|\.)push\.services\.mozilla\.com$/,
  /(^|\.)notify\.windows\.com$/,
];

const isPushServiceEndpoint = (endpoint: string) => {
  if (!URL.canParse(endpoint)) return false;
  const url = new URL(endpoint);
  return (
    url.protocol === "https:" &&
    url.port === "" &&
    PUSH_SERVICE_HOSTS.some((host) => host.test(url.hostname))
  );
};

/** Everything a push carries: the push service sees none of it, the device only this. */
export const pushPayload = (message: NotificationMessage) =>
  JSON.stringify({
    // Milestone titles are fixed text; an alert's title can name a thread, so it gets a generic one.
    title: message.kind === "alert" ? "CMDeck alert" : message.title,
    threadId: message.threadId,
    kind: message.kind,
  });

const VapidKeysJson = Schema.fromJsonString(
  Schema.Struct({
    publicKey: Schema.String,
    jwk: Schema.Struct({ x: Schema.String, y: Schema.String, d: Schema.String }),
  }),
);
const decodeKeys = Schema.decodeUnknownOption(VapidKeysJson);
const encodeKeys = Schema.encodeSync(VapidKeysJson);

const readKeys = (secrets: ServerSecretStore["Service"]) =>
  secrets
    .get(KEYS_SECRET)
    .pipe(Effect.map(Option.flatMap((bytes) => decodeKeys(new TextDecoder().decode(bytes)))));

interface SubscriptionRow {
  readonly endpoint: string;
  readonly p256dh: string;
  readonly auth: string;
}

type SendResult =
  | { readonly _tag: "sent" }
  | { readonly _tag: "gone" }
  | { readonly _tag: "failed"; readonly reason: string };

/** Web Push's channel module, listed in `notifications/drivers.ts`. Inert until the channel is on. */
export const driver = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const secrets = yield* ServerSecretStore;
  const client = yield* HttpClient.HttpClient;
  const background = yield* BackgroundPolicy.BackgroundPolicy;
  // Here, not at module scope: Notifications imports this module through `drivers.ts`.
  const isDeliveryError = Schema.is(NotificationDeliveryError);
  // shortcut: in memory, so a restart forgets cooldowns; at worst one extra push per thread.
  const lastPushed = new Map<string, number>();

  const sendOne = (
    keys: typeof VapidKeysJson.Type,
    subscription: SubscriptionRow,
    plaintext: Uint8Array,
    nowSeconds: number,
  ): Effect.Effect<SendResult> =>
    Effect.suspend(() =>
      client.execute(
        HttpClientRequest.post(subscription.endpoint).pipe(
          HttpClientRequest.setHeaders({
            authorization: vapidAuthorization({
              keys,
              endpoint: subscription.endpoint,
              subject: SUBJECT,
              nowSeconds,
            }),
            ttl: String(PUSH_TTL_SECONDS),
            "content-encoding": "aes128gcm",
          }),
          HttpClientRequest.bodyUint8Array(
            encryptPayload({ p256dh: subscription.p256dh, auth: subscription.auth, plaintext }),
            "application/octet-stream",
          ),
        ),
      ),
    ).pipe(
      Effect.map((response): SendResult => {
        if (response.status >= 200 && response.status < 300) return { _tag: "sent" };
        // The browser dropped the subscription (unsubscribed, uninstalled or expired).
        if (response.status === 404 || response.status === 410) return { _tag: "gone" };
        return { _tag: "failed", reason: `push service answered ${response.status}` };
      }),
      Effect.orElseSucceed((): SendResult => ({
        _tag: "failed",
        reason: "push service is unreachable",
      })),
      Effect.catchDefect(() =>
        Effect.succeed<SendResult>({ _tag: "failed", reason: "bad subscription keys" }),
      ),
    );

  const send = Effect.fn("WebPush.send")(
    function* (message: NotificationMessage) {
      const now = yield* Clock.currentTimeMillis;
      const requestId = needsInputRequestId(message);
      const stillPending =
        requestId === null
          ? null
          : (yield* sql<{ readonly status: string }>`SELECT status
                FROM orchestration_v2_projection_runtime_requests
                WHERE runtime_request_id = ${requestId}`)[0]?.status === "pending";
      const decision = decide({
        now,
        lastPushedAt: message.threadId === null ? undefined : lastPushed.get(message.threadId),
        focused: anyFocused((yield* background.snapshot).leases),
        stillPending,
      });
      if (decision !== "send") {
        yield* Effect.logDebug("Web Push suppressed", { decision, kind: message.kind });
        return "skipped" as const;
      }
      const keys = yield* readKeys(secrets);
      if (Option.isNone(keys)) {
        return yield* new NotificationDeliveryError({ reason: "Web Push keys are missing" });
      }
      // Revoking a device or letting its session expire stops delivery to it.
      yield* sql`DELETE FROM web_push_subscriptions WHERE session_id NOT IN (
          SELECT session_id FROM auth_sessions
          WHERE revoked_at IS NULL AND expires_at > ${DateTime.formatIso(DateTime.makeUnsafe(now))})`;
      const subscriptions = yield* sql<SubscriptionRow>`SELECT endpoint, p256dh, auth
          FROM web_push_subscriptions ORDER BY created_at`;
      if (subscriptions.length === 0) return;
      const plaintext = new TextEncoder().encode(pushPayload(message));
      const results = yield* Effect.forEach(
        subscriptions,
        (subscription) => sendOne(keys.value, subscription, plaintext, Math.floor(now / 1000)),
        { concurrency: SEND_CONCURRENCY },
      );
      for (const [index, result] of results.entries()) {
        if (result._tag !== "gone") continue;
        yield* sql`DELETE FROM web_push_subscriptions
            WHERE endpoint = ${subscriptions[index]!.endpoint}`;
      }
      const failed = results.flatMap((result) => (result._tag === "failed" ? [result.reason] : []));
      // shortcut: a retry goes to every device, so it waits until none got the push; one failing
      // device among working ones only logs.
      if (failed.length > 0 && !results.some((result) => result._tag === "sent")) {
        return yield* new NotificationDeliveryError({ reason: failed[0]! });
      }
      if (failed.length > 0) yield* Effect.logWarning("Web Push missed a device", { failed });
      if (message.threadId !== null && results.some((result) => result._tag === "sent")) {
        for (const [threadId, at] of lastPushed) {
          if (now - at >= THREAD_COOLDOWN_MS) lastPushed.delete(threadId);
        }
        lastPushed.set(message.threadId, now);
      }
    },
    Effect.mapError((error) =>
      isDeliveryError(error)
        ? error
        : new NotificationDeliveryError({ reason: "database or secret store unavailable" }),
    ),
  );

  return {
    kind: WEB_PUSH_CHANNEL_KIND,
    delayMs: (message) => (message.kind === "thread.needs_input" ? STILL_WAITING_MS : 0),
    send: (_channel, message) => send(message),
    // Turning Web Push off forgets every device; each subscribes again after it is back on.
    reconcile: (enabled) =>
      enabled.length > 0
        ? Effect.void
        : sql`DELETE FROM web_push_subscriptions`.pipe(Effect.ignoreCause({ log: true })),
    removed: () =>
      Effect.all([sql`DELETE FROM web_push_subscriptions`, secrets.remove(KEYS_SECRET)]).pipe(
        Effect.ignoreCause({ log: true }),
      ),
  } satisfies NotificationChannelDriver;
});

export class WebPush extends Context.Service<
  WebPush,
  {
    readonly status: Effect.Effect<WebPushStatus, WebPushError>;
    /** On first enable, makes the VAPID keys and the channel; off keeps the keys. */
    readonly setEnabled: (enabled: boolean) => Effect.Effect<WebPushStatus, WebPushError>;
    /** False when Web Push is off or the endpoint is not a known push service. */
    readonly subscribe: (
      sessionId: string,
      subscription: WebPushSubscriptionInput,
    ) => Effect.Effect<boolean, WebPushError>;
    readonly unsubscribe: (
      sessionId: string,
      endpoint: string,
    ) => Effect.Effect<void, WebPushError>;
  }
>()("t3/fork/webPush/WebPush") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const secrets = yield* ServerSecretStore;
  const notifications = yield* Notifications;
  const changes = yield* Semaphore.make(1);
  const toError = (cause: unknown) => new WebPushError({ cause });

  const channels = sql<{ readonly channel_id: string; readonly enabled: number }>`SELECT
      channel_id, enabled FROM notification_channels WHERE kind = ${WEB_PUSH_CHANNEL_KIND}
      ORDER BY created_at, channel_id`;

  const status: WebPush["Service"]["status"] = Effect.gen(function* () {
    const enabled = (yield* channels).some((channel) => channel.enabled === 1);
    const keys = enabled ? yield* readKeys(secrets) : Option.none();
    return {
      enabled,
      publicKey: Option.match(keys, { onNone: () => null, onSome: (k) => k.publicKey }),
    };
  }).pipe(Effect.mapError(toError), Effect.withSpan("WebPush.status"));

  const setEnabled: WebPush["Service"]["setEnabled"] = Effect.fn("WebPush.setEnabled")(
    function* (enabled) {
      if (enabled && Option.isNone(yield* readKeys(secrets))) {
        yield* secrets.set(KEYS_SECRET, new TextEncoder().encode(encodeKeys(generateVapidKeys())));
      }
      const [channel] = yield* channels;
      if (channel !== undefined) {
        yield* notifications.setChannelEnabled({ channelId: channel.channel_id, enabled });
      } else if (enabled) {
        yield* notifications.addChannel({ kind: WEB_PUSH_CHANNEL_KIND, name: "Web Push" });
      }
      return yield* status;
    },
    changes.withPermits(1),
    Effect.mapError(toError),
  );

  const subscribe: WebPush["Service"]["subscribe"] = Effect.fn("WebPush.subscribe")(function* (
    sessionId,
    subscription,
  ) {
    if (!isPushServiceEndpoint(subscription.endpoint)) return false;
    if (!(yield* status).enabled) return false;
    yield* sql`INSERT INTO web_push_subscriptions ${sql.insert({
      endpoint: subscription.endpoint,
      session_id: sessionId,
      p256dh: subscription.keys.p256dh,
      auth: subscription.keys.auth,
      created_at: yield* Clock.currentTimeMillis,
    })} ON CONFLICT (endpoint) DO UPDATE SET session_id = excluded.session_id,
        p256dh = excluded.p256dh, auth = excluded.auth`;
    yield* AuditLog.note({
      kind: "web_push.subscribed",
      subject: sessionId,
      detail: { pushService: new URL(subscription.endpoint).hostname },
    });
    return true;
  }, Effect.mapError(toError));

  const unsubscribe: WebPush["Service"]["unsubscribe"] = (sessionId, endpoint) =>
    sql`DELETE FROM web_push_subscriptions
        WHERE endpoint = ${endpoint} AND session_id = ${sessionId}`.pipe(
      Effect.asVoid,
      Effect.mapError(toError),
      Effect.withSpan("WebPush.unsubscribe"),
    );

  return WebPush.of({ status, setEnabled, subscribe, unsubscribe });
});

export const layer = Layer.effect(WebPush, make);
