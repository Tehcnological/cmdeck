// Fork-only. A Slack adapter over Socket Mode: one outbound WebSocket, no inbound port, no SDK
// (WI-3.02). Inbound events arrive on the socket and are acked at once; replies use the Web API.
// The Enterprise Grid gate follows Kiro Crew@b75544f0 src/kiro_crew/slack/enterprise.py (Apache-2.0),
// changed to refuse Grid workspaces unless allow-listed.
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Socket from "effect/socket/Socket";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";

import { upstreamWebSocketConstructor } from "../../device/DeviceHubProxy.ts";
import {
  type InboundEvent,
  type MessagingAdapter,
  MessagingTransportError,
  type OutboundButton,
} from "./MessagingAdapter.ts";
import { makeDriver } from "./driver.ts";

const CALL_TIMEOUT = "30 seconds";
/** A quiet socket still returns this often, so the driver's deny-on-silence check keeps running. */
const QUIET_RECEIVE = "25 seconds";
/** Slack truncates longer message text; a section block holds at most 3000 characters. */
const MAX_TEXT = 4000;
const MAX_SECTION = 3000;
const MAX_LABEL = 75;

/** One Web API call, answering the reply when Slack says `ok`. Tests replace it with a fake. */
export type SlackCall = (
  method: string,
  token: string,
  params: Readonly<Record<string, unknown>>,
) => Effect.Effect<Readonly<Record<string, unknown>>, MessagingTransportError>;

export interface SlackSocket {
  /** The next frames in order; fails once the socket is closed. */
  readonly pull: Effect.Effect<ReadonlyArray<string>, MessagingTransportError>;
  readonly send: (frame: string) => Effect.Effect<void, MessagingTransportError>;
}

export interface SlackTransport {
  readonly call: SlackCall;
  /** Opens the socket; it closes with the scope. */
  readonly open: (url: string) => Effect.Effect<SlackSocket, MessagingTransportError, Scope.Scope>;
}

const unreachable = () => new MessagingTransportError({ reason: "Slack is unreachable" });

const Reply = Schema.Record(Schema.String, Schema.Unknown);
const decodeReply = Schema.decodeUnknownOption(Schema.fromJsonString(Reply));

/** Form-encoded, which every Web API method accepts; the token travels only in the header. */
export const httpCall =
  (client: HttpClient.HttpClient): SlackCall =>
  (method, token, params) =>
    client
      .execute(
        HttpClientRequest.post(`https://slack.com/api/${method}`).pipe(
          HttpClientRequest.bearerToken(token),
          HttpClientRequest.bodyUrlParams(
            Object.fromEntries(
              Object.entries(params).map(([key, value]) => [
                key,
                typeof value === "string" ? value : JSON.stringify(value),
              ]),
            ),
          ),
        ),
      )
      .pipe(
        Effect.flatMap((response) =>
          Effect.map(response.text, (body) => ({ status: response.status, body })),
        ),
        Effect.timeout(CALL_TIMEOUT),
        Effect.mapError(unreachable),
        Effect.flatMap(({ status, body }) => {
          const reply = decodeReply(body);
          if (Option.isSome(reply) && reply.value.ok === true) return Effect.succeed(reply.value);
          const said = Option.isSome(reply) ? reply.value.error : undefined;
          return Effect.fail(
            new MessagingTransportError({
              reason: typeof said === "string" ? `Slack: ${said}` : `Slack answered ${status}`,
            }),
          );
        }),
      );

const openSocket: SlackTransport["open"] = Effect.fn("Slack.openSocket")(
  function* (url: string) {
    const socket = yield* Socket.makeWebSocket(url, { openTimeout: "10 seconds" });
    const reader = yield* socket.reader;
    const writer = yield* socket.writer;
    const decoder = new TextDecoder();
    return {
      pull: reader.pull.pipe(
        Effect.map((frames) =>
          frames.map((frame) => (typeof frame === "string" ? frame : decoder.decode(frame))),
        ),
        Effect.mapError(
          (cause) => new MessagingTransportError({ reason: "Slack socket closed", cause }),
        ),
      ),
      send: (frame: string) => writer.write(frame).pipe(Effect.mapError(unreachable)),
    } satisfies SlackSocket;
  },
  Effect.provide(upstreamWebSocketConstructor),
  Effect.mapError(unreachable),
);

const Envelope = Schema.Struct({
  envelope_id: Schema.optionalKey(Schema.String),
  type: Schema.String,
  payload: Schema.optionalKey(Schema.Unknown),
});
const decodeEnvelope = Schema.decodeUnknownOption(Schema.fromJsonString(Envelope));
const encodeAck = Schema.encodeEffect(
  Schema.fromJsonString(Schema.Struct({ envelope_id: Schema.String })),
);

const EventCallback = Schema.Struct({
  enterprise_id: Schema.optionalKey(Schema.NullOr(Schema.String)),
  is_enterprise_install: Schema.optionalKey(Schema.Boolean),
  event: Schema.Struct({
    type: Schema.String,
    user: Schema.optionalKey(Schema.String),
    bot_id: Schema.optionalKey(Schema.String),
    subtype: Schema.optionalKey(Schema.String),
    channel: Schema.optionalKey(Schema.String),
    channel_type: Schema.optionalKey(Schema.String),
    text: Schema.optionalKey(Schema.String),
    ts: Schema.optionalKey(Schema.String),
    thread_ts: Schema.optionalKey(Schema.String),
  }),
});
const decodeEventCallback = Schema.decodeUnknownOption(EventCallback);

const BlockActions = Schema.Struct({
  type: Schema.Literal("block_actions"),
  enterprise: Schema.optionalKey(Schema.NullOr(Schema.Struct({ id: Schema.String }))),
  is_enterprise_install: Schema.optionalKey(Schema.Boolean),
  user: Schema.Struct({ id: Schema.String }),
  channel: Schema.optionalKey(Schema.Struct({ id: Schema.String })),
  message: Schema.optionalKey(
    Schema.Struct({ ts: Schema.String, thread_ts: Schema.optionalKey(Schema.String) }),
  ),
  actions: Schema.Array(Schema.Struct({ value: Schema.optionalKey(Schema.String) })),
});
const decodeBlockActions = Schema.decodeUnknownOption(BlockActions);

const ChannelConfig = Schema.Struct({
  allowedEnterpriseIds: Schema.optionalKey(Schema.Array(Schema.String)),
});
const decodeConfig = Schema.decodeUnknownOption(ChannelConfig);

/** A reply inside a Slack thread is its own chat, `channel:thread_ts`; a thread's root is not. */
const chatIdOf = (channel: string, ts: string | undefined, threadTs: string | undefined) =>
  threadTs !== undefined && threadTs !== ts ? `${channel}:${threadTs}` : channel;

const splitChatId = (chatId: string) => {
  const [channel = chatId, threadTs] = chatId.split(":");
  return { channel, ...(threadTs === undefined ? {} : { thread_ts: threadTs }) };
};

const clip = (text: string, max: number) =>
  text.length > max ? `${text.slice(0, max - 1)}…` : text;

/** Slack reads `<`, `>` and `&` as markup (`<!channel>` pings), so outbound text escapes them. */
const escape = (text: string) =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
const unescape = (text: string) =>
  text.replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&");

const section = (text: string) => ({
  type: "section",
  text: { type: "plain_text", text: clip(text, MAX_SECTION), emoji: false },
});

const blocks = (text: string, buttons: ReadonlyArray<ReadonlyArray<OutboundButton>>) => [
  section(text),
  ...buttons.map((row, r) => ({
    type: "actions",
    elements: row.map((button, i) => ({
      type: "button",
      action_id: `cmdeck-${r}-${i}`,
      text: { type: "plain_text", text: clip(button.label, MAX_LABEL), emoji: false },
      value: button.data,
    })),
  })),
];

const GRID_REFUSED = "Enterprise Grid workspace not allowed";

/**
 * `secret` holds both tokens (see `slackSecret`). The socket opens on the first `receive` and
 * reopens after Slack's `disconnect` envelope or a dropped connection; `close` shuts it at once.
 */
export const makeSlackAdapter = (
  transport: SlackTransport,
  secret: string,
  config: unknown,
): MessagingAdapter => {
  const [appToken = "", botToken = ""] = secret.split("\n");
  const allowedEnterprises = new Set(
    Option.match(decodeConfig(config), {
      onNone: () => [],
      onSome: (decoded) => decoded.allowedEnterpriseIds ?? [],
    }),
  );
  /** Grid workspaces carry an enterprise id; only an allow-listed one is served. */
  const refusedGrid = (enterpriseId: string | null | undefined, enterpriseInstall?: boolean) =>
    (Boolean(enterpriseId) || enterpriseInstall === true) &&
    !allowedEnterprises.has(enterpriseId ?? "");

  let live: { readonly scope: Scope.Closeable; readonly socket: SlackSocket } | null = null;

  const drop = Effect.suspend(() => {
    const current = live;
    live = null;
    return current === null ? Effect.void : Scope.close(current.scope, Exit.void);
  });

  const connect = Effect.gen(function* () {
    const auth = yield* transport.call("auth.test", botToken, {});
    const enterpriseId = typeof auth.enterprise_id === "string" ? auth.enterprise_id : null;
    if (refusedGrid(enterpriseId, auth.is_enterprise_install === true)) {
      return yield* new MessagingTransportError({ reason: GRID_REFUSED, fatal: true });
    }
    const opened = yield* transport.call("apps.connections.open", appToken, {});
    if (typeof opened.url !== "string") {
      return yield* new MessagingTransportError({ reason: "Slack gave no socket address" });
    }
    const scope = yield* Scope.make();
    const socket = yield* transport.open(opened.url).pipe(
      Scope.provide(scope),
      Effect.onError(() => Scope.close(scope, Exit.void)),
    );
    live = { scope, socket };
    return live;
  });

  const toEvents = (type: string, payload: unknown): ReadonlyArray<InboundEvent> => {
    if (type === "events_api") {
      const decoded = decodeEventCallback(payload);
      if (Option.isNone(decoded)) return [];
      const { event } = decoded.value;
      // The bot's own posts and edits come back as events too; only people's new messages count.
      if (event.type !== "message" || event.bot_id !== undefined || event.subtype !== undefined) {
        return [];
      }
      if (event.user === undefined || event.channel === undefined || event.text === undefined) {
        return [];
      }
      const chatId = chatIdOf(event.channel, event.ts, event.thread_ts);
      if (refusedGrid(decoded.value.enterprise_id, decoded.value.is_enterprise_install)) {
        return [{ type: "refused", chatId, senderId: event.user, reason: GRID_REFUSED }];
      }
      return [
        {
          type: "text",
          chatId,
          senderId: event.user,
          senderName: chatId === event.channel ? event.user : `${event.user} in a thread`,
          isPrivate: event.channel_type === "im",
          text: unescape(event.text),
        },
      ];
    }
    if (type === "interactive") {
      const decoded = decodeBlockActions(payload);
      if (Option.isNone(decoded)) return [];
      const { user, channel, message, actions } = decoded.value;
      if (channel === undefined || message === undefined) return [];
      const chatId = chatIdOf(channel.id, message.ts, message.thread_ts);
      if (refusedGrid(decoded.value.enterprise?.id, decoded.value.is_enterprise_install)) {
        return [{ type: "refused", chatId, senderId: user.id, reason: GRID_REFUSED }];
      }
      return actions.flatMap((action): ReadonlyArray<InboundEvent> =>
        action.value === undefined
          ? []
          : [
              {
                type: "action",
                actionId: `${user.id}|${chatId}`,
                chatId,
                senderId: user.id,
                // Direct-message channel ids start with D; buttons anywhere else are refused.
                isPrivate: channel.id.startsWith("D"),
                messageId: message.ts,
                data: action.value,
              },
            ],
      );
    }
    return [];
  };

  return {
    close: drop,
    isThreadChat: (chatId) => chatId.includes(":"),
    receive: Effect.fn("Slack.receive")(function* () {
      const current = live ?? (yield* connect);
      const pulled = yield* current.socket.pull.pipe(
        Effect.tapError(() => drop),
        Effect.timeoutOption(QUIET_RECEIVE),
      );
      const frames = Option.getOrElse(pulled, () => []);
      const events: Array<InboundEvent> = [];
      for (const frame of frames) {
        const envelope = decodeEnvelope(frame);
        if (Option.isNone(envelope)) continue;
        const { envelope_id: envelopeId, type, payload } = envelope.value;
        // Acked before handling: Slack redelivers anything not acked within three seconds.
        if (envelopeId !== undefined) {
          const ack = yield* encodeAck({ envelope_id: envelopeId }).pipe(
            Effect.mapError(unreachable),
          );
          yield* current.socket.send(ack).pipe(Effect.tapError(() => drop));
        }
        if (type === "disconnect") {
          // Slack is rotating this connection; the next receive opens a fresh one.
          yield* drop;
          break;
        }
        events.push(...toEvents(type, payload));
      }
      return { events, cursor: null };
    }),
    send: (message) =>
      transport
        .call("chat.postMessage", botToken, {
          ...splitChatId(message.chatId),
          text: clip(escape(message.text), MAX_TEXT),
          ...(message.buttons === undefined
            ? {}
            : { blocks: blocks(message.text, message.buttons) }),
        })
        .pipe(Effect.map((reply) => ({ messageId: typeof reply.ts === "string" ? reply.ts : "" }))),
    // Replacing the blocks with plain text drops the buttons.
    edit: (chatId, messageId, text) =>
      transport
        .call("chat.update", botToken, {
          channel: splitChatId(chatId).channel,
          ts: messageId,
          text: clip(escape(text), MAX_TEXT),
          blocks: [section(text)],
        })
        .pipe(Effect.asVoid),
    // A button press has no toast in Slack; the note goes to the presser only.
    acknowledge: (actionId, text) => {
      if (text === undefined) return Effect.void;
      const [user = "", chatId = ""] = actionId.split("|");
      return transport
        .call("chat.postEphemeral", botToken, { ...splitChatId(chatId), user, text: escape(text) })
        .pipe(Effect.asVoid);
    },
  };
};

/** Bot tokens start `xoxb-`, app-level tokens `xapp-`; checked before they are stored. */
export const isSlackBotToken = (token: string) => /^xoxb-[A-Za-z0-9-]{10,250}$/.test(token);
export const isSlackAppToken = (token: string) => /^xapp-[A-Za-z0-9-]{10,250}$/.test(token);

/** Both tokens in one secret, so the channel keeps one reference and deleting it drops both. */
export const slackSecret = (appToken: string, botToken: string) => `${appToken}\n${botToken}`;

/** Slack's channel module, listed in `notifications/drivers.ts`. Inert until a channel is on. */
export const driver = Effect.gen(function* () {
  const client = yield* HttpClient.HttpClient;
  const transport: SlackTransport = { call: httpCall(client), open: openSocket };
  return yield* makeDriver({ kind: "slack", name: "Slack", commandPrefix: "" }, (secret, channel) =>
    makeSlackAdapter(transport, secret, channel.config),
  );
});
