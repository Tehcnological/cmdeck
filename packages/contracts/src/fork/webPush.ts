import * as Schema from "effect/Schema";

/** The notification channel kind Web Push delivers (WI-3.11). */
export const WEB_PUSH_CHANNEL_KIND = "web-push";

/** Where a browser adds (POST) or drops (DELETE) its subscription, as its own session. */
export const WEB_PUSH_SUBSCRIPTION_PATH = "/api/cmdeck/web-push/subscription";

export const WebPushStatus = Schema.Struct({
  enabled: Schema.Boolean,
  /** The VAPID public key a browser subscribes with; null until Web Push is first enabled. */
  publicKey: Schema.NullOr(Schema.String),
});
export type WebPushStatus = typeof WebPushStatus.Type;

export const WebPushSetEnabledInput = Schema.Struct({ enabled: Schema.Boolean });
export type WebPushSetEnabledInput = typeof WebPushSetEnabledInput.Type;

const Base64Url = Schema.String.check(Schema.isPattern(/^[\w-]+=*$/), Schema.isMaxLength(200));

/** A browser's `PushSubscription.toJSON()`, minus what the server ignores. */
export const WebPushSubscriptionInput = Schema.Struct({
  endpoint: Schema.String.check(Schema.isPattern(/^https:\/\/\S+$/), Schema.isMaxLength(1000)),
  keys: Schema.Struct({ p256dh: Base64Url, auth: Base64Url }),
});
export type WebPushSubscriptionInput = typeof WebPushSubscriptionInput.Type;

export const WebPushUnsubscribeInput = Schema.Struct({
  endpoint: Schema.String.check(Schema.isMaxLength(1000)),
});
export type WebPushUnsubscribeInput = typeof WebPushUnsubscribeInput.Type;

export class WebPushError extends Schema.TaggedError<WebPushError>()("WebPushError", {
  cause: Schema.optionalKey(Schema.Defect()),
}) {
  override get message(): string {
    return "Could not change Web Push.";
  }
}
