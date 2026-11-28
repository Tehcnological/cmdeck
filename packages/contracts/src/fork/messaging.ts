import * as Schema from "effect/Schema";

/** Chat apps a messaging channel can be; each is a notification channel kind too. */
export const MessagingKind = Schema.Literals(["slack", "telegram"]);
export type MessagingKind = typeof MessagingKind.Type;

/** Telegram user ids are positive integers, kept as text so none loses precision; Slack's are U/W ids. */
export const MESSAGING_SENDER_ID_PATTERNS: Record<MessagingKind, RegExp> = {
  slack: /^[UW][A-Z0-9]{2,20}$/,
  telegram: /^\d{1,20}$/,
};

/** A Slack Enterprise Grid organization id. */
export const SLACK_ENTERPRISE_ID_PATTERN = /^E[A-Z0-9]{2,20}$/;

export const MessagingConnectInput = Schema.Struct({
  kind: MessagingKind,
  name: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(80)),
  /** The bot token. Stored in the server's secret store; the channel keeps only its name. */
  token: Schema.String.check(Schema.isMaxLength(200)),
  /** Sender ids allowed to talk to the bot. An empty list is refused. */
  allowedUserIds: Schema.Array(Schema.String).check(Schema.isMaxLength(50)),
  /** Slack only: the app-level token (xapp-) Socket Mode connects with; `token` is the bot token. */
  appToken: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(300))),
  /** Slack only: Enterprise Grid organizations allowed. Without one, a Grid workspace is refused. */
  allowedEnterpriseIds: Schema.optionalKey(
    Schema.Array(Schema.String).check(Schema.isMaxLength(20)),
  ),
});
export type MessagingConnectInput = typeof MessagingConnectInput.Type;

/** A private chat with an allowed sender; inbound text there becomes turns on `threadId`. */
export const MessagingChat = Schema.Struct({
  kind: Schema.String,
  channelId: Schema.String,
  channelName: Schema.String,
  chatId: Schema.String,
  /** The sender's display name, as the chat app gave it. */
  label: Schema.String,
  threadId: Schema.NullOr(Schema.String),
  threadTitle: Schema.NullOr(Schema.String),
});
export type MessagingChat = typeof MessagingChat.Type;

export const MessagingChatInput = Schema.Struct({
  channelId: Schema.String,
  chatId: Schema.String,
});
export type MessagingChatInput = typeof MessagingChatInput.Type;

export const MessagingErrorReason = Schema.Literals([
  "empty_allowlist",
  "invalid_sender_id",
  "invalid_enterprise_id",
  "invalid_token",
  "chat_not_found",
  "thread_not_found",
  "unavailable",
]);
export type MessagingErrorReason = typeof MessagingErrorReason.Type;

export class MessagingError extends Schema.TaggedError<MessagingError>()("MessagingError", {
  reason: MessagingErrorReason,
  cause: Schema.optionalKey(Schema.Defect()),
}) {
  override get message(): string {
    return `Messaging: ${this.reason.replaceAll("_", " ")}.`;
  }
}
