// Fork-only. Turns a MessagingAdapter into a notification channel that also listens (WI-3.01).
// Deny-on-silence approvals bound to one request, and the 5-minute window and 1-30 s poll backoff,
// follow Kiro Crew@b75544f0 src/kiro_crew/messaging/approval.py and telegram/client_polling.py
// (Apache-2.0); rewritten for button callbacks mapped server-side instead of typed replies.
import {
  CommandId,
  MessageId,
  ProjectId,
  RuntimeRequestId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { type AuditDetailValue, MessagingError } from "@t3tools/contracts/fork";
import type { OrchestrationV2StoredEvent } from "@t3tools/contracts/orchestrationV2";
import { redactSecrets } from "@t3tools/shared/redaction";
import * as Clock from "effect/Clock";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FiberMap from "effect/FiberMap";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import * as ThreadManagementService from "../../orchestration-v2/ThreadManagementService.ts";
import { MENTION } from "../../scheduledTasks/webhookTemplate.ts";
import * as AuditLog from "../audit/AuditLog.ts";
import {
  needsInputRequestId,
  type NotificationChannelDriver,
  type NotificationChannelTarget,
  NotificationDeliveryError,
  type NotificationMessage,
} from "../notifications/Notifications.ts";
import { ServerSecretStore } from "../secrets/EncryptedSecretStore.ts";
import type { InboundEvent, MessagingAdapter, OutboundButton } from "./MessagingAdapter.ts";

/** An unanswered approval prompt is declined after this long: silence never approves. */
const APPROVAL_TIMEOUT_MS = 5 * 60 * 1000;
/** A claim whose answer never settled (the server died mid-dispatch) is open again after this. */
const CLAIM_STALE_MS = 60_000;
/** One chat's send, well inside the outbox's 30 s, so a hung chat cannot cost the rest theirs. */
const CHAT_SEND_TIMEOUT = "10 seconds";
/** A chat's delivery record outlives every retry of its message. */
const DELIVERY_KEPT_MS = 24 * 60 * 60 * 1000;
const BACKOFF_MAX_MS = 30_000;
const FAILURES_BEFORE_WARNING = 3;
/** Size cap on the text a message becomes, after the mention breaker lengthened it. */
const MAX_TURN_TEXT = 8_000;
const MAX_REPLY_TEXT = 3_000;
const MAX_PROMPT_TEXT = 1_000;
const BIND_CHOICES = 8;
const TITLE_CHARS = 40;

const APPROVE = "ok:";
const DENY = "no:";
const BIND = "bind:";

/** What differs between chat apps in the driver's own words. */
export interface MessagingApp {
  readonly kind: string;
  /** Shown in replies, such as "Approved from Slack." */
  readonly name: string;
  /** "/" where the app delivers slash commands as text (Telegram); "" where it eats them (Slack). */
  readonly commandPrefix: "/" | "";
}

const helpText = (prefix: string) =>
  [
    "Messages here become turns on the bound CMDeck thread.",
    `${prefix}bind picks the thread, ${prefix}unbind stops forwarding.`,
    "Approval requests from that thread arrive with Approve and Deny buttons; no answer within 5 minutes denies.",
  ].join("\n");

type Decision = "accept" | "decline";

/** What the service does to threads. Tests pass a fake; the server uses ThreadManagementService. */
export interface MessagingThreads {
  /** `key` names the inbound event, so a replayed one hits the same command receipt. */
  readonly send: (
    threadId: string,
    text: string,
    key: string | undefined,
  ) => Effect.Effect<void, MessagingError>;
  /** Answers with the decision that took effect: the approval policy can decline an accept. */
  readonly respond: (
    threadId: string,
    requestId: string,
    decision: Decision,
  ) => Effect.Effect<Decision, MessagingError>;
}

/** The decision the orchestrator recorded for the request; a replayed command records none. */
const recordedDecision = (
  storedEvents: ReadonlyArray<OrchestrationV2StoredEvent>,
  requestId: string,
  asked: Decision,
): Decision => {
  for (const { event } of storedEvents) {
    if (event.type !== "runtime-request.updated" || event.payload.id !== requestId) continue;
    const decision = event.payload.decision;
    if (decision !== undefined) return decision.startsWith("accept") ? "accept" : "decline";
  }
  return asked;
};

export const threadsPort = Effect.gen(function* () {
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const random = yield* SecureRandom.SecureRandom;
  const sql = yield* SqlClient.SqlClient;
  const unavailable = (cause: unknown) => new MessagingError({ reason: "unavailable", cause });
  return {
    send: Effect.fn("Messaging.sendToThread")(
      function* (threadId: string, text: string, key: string | undefined) {
        const [row] = yield* sql<{ readonly project_id: string }>`SELECT project_id
            FROM orchestration_v2_projection_threads
            WHERE thread_id = ${threadId} AND deleted_at IS NULL AND archived_at IS NULL`;
        if (row === undefined) return yield* new MessagingError({ reason: "thread_not_found" });
        const id = key ?? (yield* random.uuidV4());
        yield* threads.sendToThread({
          projectId: ProjectId.make(row.project_id),
          commandId: CommandId.make(`messaging:${id}`),
          threadId: ThreadId.make(threadId),
          messageId: MessageId.make(`messaging:${id}`),
          text,
          attachments: [],
          mode: "auto",
          createdBy: "user",
          creationSource: "server",
        });
      },
      Effect.mapError((error) => (isMessagingError(error) ? error : unavailable(error))),
    ),
    respond: Effect.fn("Messaging.respond")(function* (
      threadId: string,
      requestId: string,
      decision: Decision,
    ) {
      const result = yield* threads.dispatch({
        type: "runtime-request.respond",
        commandId: CommandId.make(`messaging:${yield* random.uuidV4()}`),
        threadId: ThreadId.make(threadId),
        requestId: RuntimeRequestId.make(requestId),
        decision,
      });
      return recordedDecision(result.storedEvents, requestId, decision);
    }, Effect.mapError(unavailable)),
  } satisfies MessagingThreads;
});

const isMessagingError = Schema.is(MessagingError);
const ChannelConfig = Schema.Struct({ allowedUserIds: Schema.Array(Schema.String) });
const decodeConfig = Schema.decodeUnknownOption(ChannelConfig);

const allowlist = (target: NotificationChannelTarget) =>
  new Set(
    Option.match(decodeConfig(target.config), {
      onNone: () => [],
      onSome: (config) => config.allowedUserIds,
    }),
  );

const clip = (text: string, max: number) =>
  text.length > max ? `${text.slice(0, max - 1)}…` : text;

/** Untrusted chat text entering a prompt: mentions broken, then the whole text capped. */
const toTurnText = (text: string) => clip(text.trim().replace(MENTION, "$&⁠"), MAX_TURN_TEXT);

/** Without a prefix only the bare words count, so ordinary text never reads as a command. */
const commandOf = (text: string, prefix: MessagingApp["commandPrefix"]) => {
  const match = (prefix === "/" ? /^\/([a-z]+)(?:@\w+)?(?:\s|$)/i : /^(bind|unbind|help)$/i).exec(
    text.trim(),
  );
  return match === null ? null : match[1]!.toLowerCase();
};

const RUN_SETTLED_PREFIX = "thread.run_settled:";

/** The run a `thread.run_settled` message is about; its milestone id carries it. */
const settledRunId = (message: NotificationMessage) =>
  message.kind === "thread.run_settled" && message.dedupeId.startsWith(RUN_SETTLED_PREFIX)
    ? message.dedupeId.slice(RUN_SETTLED_PREFIX.length)
    : null;

const backoffMs = (failures: number) => Math.min(1000 * 2 ** (failures - 1), BACKOFF_MAX_MS);

interface ThreadRow {
  readonly thread_id: string;
  readonly title: string;
}

/**
 * The channel module for one chat app. Nothing runs until `reconcile` hands it an enabled
 * channel; then one listener per channel long-polls until the channel is disabled or deleted.
 */
export const makeDriverWith = Effect.fn("Messaging.makeDriver")(function* (
  app: MessagingApp,
  connect: (token: string, channel: NotificationChannelTarget) => MessagingAdapter,
  threads: MessagingThreads,
) {
  const { kind, commandPrefix } = app;
  const sql = yield* SqlClient.SqlClient;
  const secrets = yield* ServerSecretStore;
  const random = yield* SecureRandom.SecureRandom;
  const listeners = yield* FiberMap.make<string>();
  /** Requests whose expiry decline failed, so a retry that keeps failing is reported once. */
  const failedExpiries = new Set<string>();

  const audit = (
    event: string,
    channel: NotificationChannelTarget,
    detail: Readonly<Record<string, AuditDetailValue>>,
  ) =>
    AuditLog.note({
      kind: `messaging.${event}`,
      actor: kind,
      subject: channel.id,
      detail: { channelKind: kind, ...detail },
    });

  const adapterFor = Effect.fn("Messaging.adapterFor")(
    function* (channel: NotificationChannelTarget) {
      const stored =
        channel.secretRef === null ? Option.none() : yield* secrets.get(channel.secretRef);
      if (Option.isNone(stored)) return yield* Effect.fail("bot token missing");
      return connect(new TextDecoder().decode(stored.value), channel);
    },
    Effect.mapError(() => "bot token missing"),
  );

  const threadTitle = (threadId: string) =>
    sql<ThreadRow>`SELECT thread_id, title FROM orchestration_v2_projection_threads
        WHERE thread_id = ${threadId} AND deleted_at IS NULL AND archived_at IS NULL`.pipe(
      Effect.map((rows) => rows[0] ?? null),
    );

  const recentThreads = sql<ThreadRow>`SELECT thread_id, title
      FROM orchestration_v2_projection_threads
      WHERE deleted_at IS NULL AND archived_at IS NULL
        AND COALESCE(json_extract(payload_json, '$.lineage.relationshipToParent'), '') <> 'subagent'
      ORDER BY updated_at DESC LIMIT ${BIND_CHOICES}`;

  /** The prompt of a request still waiting for an approval, or null when there is none. */
  const pendingApproval = (threadId: string, requestId: string) =>
    sql<{ readonly prompt: string | null }>`SELECT
          (SELECT json_extract(i.payload_json, '$.prompt')
            FROM orchestration_v2_projection_turn_items i
            WHERE i.thread_id = r.thread_id AND i.type = 'approval_request'
              AND json_extract(i.payload_json, '$.requestId') = r.runtime_request_id
            LIMIT 1) AS prompt
        FROM orchestration_v2_projection_runtime_requests r
        WHERE r.thread_id = ${threadId} AND r.runtime_request_id = ${requestId}
          AND r.status = 'pending'
          AND r.kind NOT IN ('user_input', 'mcp-elicitation', 'dynamic_tool_call', 'auth_refresh')`.pipe(
      Effect.map((rows) => (rows[0] === undefined ? null : { prompt: rows[0].prompt ?? "" })),
    );

  /** The settled run's last answer, never a later run's; null when it gave none. */
  const runReply = (threadId: string, runId: string) =>
    sql<{ readonly text: string | null }>`SELECT json_extract(payload_json, '$.text') AS text
        FROM orchestration_v2_projection_messages
        WHERE thread_id = ${threadId} AND run_id = ${runId} AND role = 'assistant'
          AND streaming = 0
        ORDER BY created_at DESC, message_id DESC LIMIT 1`.pipe(
      Effect.map((rows) => rows[0]?.text ?? null),
    );

  /**
   * Claims every unsettled prompt of a request at once, so one answer wins. A claim is final only
   * once `decision` is set; one left by a server that died mid-answer opens again when stale.
   */
  const claim = (requestId: string, now: number) =>
    sql<{
      readonly token: string;
      readonly channel_id: string;
      readonly chat_id: string;
      readonly message_id: string | null;
      readonly text: string;
    }>`UPDATE messaging_approvals SET resolved_at = ${now}
        WHERE request_id = ${requestId} AND decision IS NULL
          AND (resolved_at IS NULL OR resolved_at <= ${now - CLAIM_STALE_MS})
        RETURNING token, channel_id, chat_id, message_id, text`;

  /**
   * Runs the answer with the claim held: success records it, failure or interruption releases it.
   * A success is recorded even when an expiry took the stale claim meanwhile: the orchestrator
   * refuses answers to a request that is no longer pending, so the one it took is the decision.
   */
  const settle = <E>(requestId: string, claimedAt: number, answer: Effect.Effect<Decision, E>) =>
    answer.pipe(
      Effect.onExit((exit) =>
        (Exit.isSuccess(exit)
          ? sql`UPDATE messaging_approvals SET decision = ${exit.value}
              WHERE request_id = ${requestId} AND decision IS NULL`
          : sql`UPDATE messaging_approvals SET resolved_at = NULL
              WHERE request_id = ${requestId} AND resolved_at = ${claimedAt} AND decision IS NULL`
        ).pipe(Effect.ignore),
      ),
    );

  const rememberChat = (channelId: string, chatId: string, label: string, now: number) =>
    sql`INSERT INTO messaging_chats (channel_id, chat_id, label, thread_id, updated_at)
        VALUES (${channelId}, ${chatId}, ${label}, NULL, ${now})
        ON CONFLICT (channel_id, chat_id) DO UPDATE SET label = excluded.label`;

  const boundThread = (channelId: string, chatId: string) =>
    sql<{ readonly thread_id: string | null }>`SELECT thread_id FROM messaging_chats
        WHERE channel_id = ${channelId} AND chat_id = ${chatId}`.pipe(
      Effect.map((rows) => rows[0]?.thread_id ?? null),
    );

  const onText = Effect.fn("Messaging.onText")(function* (
    channel: NotificationChannelTarget,
    adapter: MessagingAdapter,
    event: Extract<InboundEvent, { readonly type: "text" }>,
  ) {
    const now = yield* Clock.currentTimeMillis;
    yield* rememberChat(channel.id, event.chatId, clip(event.senderName, 80), now);
    const command = commandOf(event.text, commandPrefix);
    yield* audit("inbound", channel, {
      chatId: event.chatId,
      senderId: event.senderId,
      command: command ?? "text",
      length: event.text.length,
    });
    const reply = (text: string, buttons?: ReadonlyArray<ReadonlyArray<OutboundButton>>) =>
      adapter.send({ chatId: event.chatId, text, buttons });
    if (command === "bind") {
      const choices = yield* recentThreads;
      if (choices.length === 0) return yield* reply("There are no threads to bind yet.");
      yield* sql`DELETE FROM messaging_bind_choices
          WHERE channel_id = ${channel.id} AND chat_id = ${event.chatId}`;
      const buttons: Array<ReadonlyArray<OutboundButton>> = [];
      for (const thread of choices) {
        const token = (yield* random.uuidV4()).replaceAll("-", "");
        yield* sql`INSERT INTO messaging_bind_choices (token, channel_id, chat_id, thread_id)
            VALUES (${token}, ${channel.id}, ${event.chatId}, ${thread.thread_id})`;
        buttons.push([{ label: clip(thread.title, TITLE_CHARS), data: `${BIND}${token}` }]);
      }
      return yield* reply("Which thread should this chat drive?", buttons);
    }
    if (command === "unbind") {
      yield* sql`UPDATE messaging_chats SET thread_id = NULL, updated_at = ${now}
          WHERE channel_id = ${channel.id} AND chat_id = ${event.chatId}`;
      return yield* reply("Unbound. Messages here no longer reach a thread.");
    }
    if (command !== null) return yield* reply(helpText(commandPrefix));
    const threadId = yield* boundThread(channel.id, event.chatId);
    const thread = threadId === null ? null : yield* threadTitle(threadId);
    if (thread === null) {
      return yield* reply(`No thread is bound to this chat. Send ${commandPrefix}bind.`);
    }
    const key = event.eventId === undefined ? undefined : `${channel.id}:${event.eventId}`;
    const sent = yield* threads
      .send(thread.thread_id, toTurnText(event.text), key)
      .pipe(Effect.result);
    yield* reply(
      Result.isSuccess(sent)
        ? `Sent to "${clip(thread.title, TITLE_CHARS)}".`
        : "Could not start a turn on that thread. Check it in CMDeck.",
    );
  });

  const answer = Effect.fn("Messaging.answer")(function* (
    channel: NotificationChannelTarget,
    adapter: MessagingAdapter,
    event: Extract<InboundEvent, { readonly type: "action" }>,
    token: string,
    decision: "accept" | "decline",
  ) {
    const now = yield* Clock.currentTimeMillis;
    const [prompt] = yield* sql<{
      readonly thread_id: string;
      readonly request_id: string;
      readonly created_at: number;
    }>`SELECT thread_id, request_id, created_at FROM messaging_approvals
        WHERE token = ${token} AND channel_id = ${channel.id} AND chat_id = ${event.chatId}`;
    if (prompt === undefined || prompt.created_at <= now - APPROVAL_TIMEOUT_MS) {
      return yield* adapter.acknowledge(event.actionId, "This request is no longer open.");
    }
    const claimed = yield* claim(prompt.request_id, now);
    if (!claimed.some((row) => row.token === token)) {
      return yield* adapter.acknowledge(event.actionId, "Already answered.");
    }
    const responded = yield* settle(
      prompt.request_id,
      now,
      threads.respond(prompt.thread_id, prompt.request_id, decision),
    ).pipe(Effect.result);
    if (Result.isFailure(responded)) {
      yield* Effect.logWarning("Messaging could not answer an approval", {
        channelId: channel.id,
        requestId: prompt.request_id,
        cause: responded.failure,
      });
      // The claim is released and the buttons stay, so another press can try again.
      return yield* adapter.acknowledge(
        event.actionId,
        "Could not answer it; it may be settled in CMDeck already.",
      );
    }
    const effective = responded.success;
    yield* audit("approval_answered", channel, {
      requestId: prompt.request_id,
      senderId: event.senderId,
      decision: effective,
    });
    const outcome =
      effective === "accept"
        ? `Approved from ${app.name}.`
        : decision === "accept"
          ? "Your approval policy denied it."
          : `Denied from ${app.name}.`;
    yield* adapter.acknowledge(event.actionId, outcome);
    for (const row of claimed) {
      if (row.channel_id !== channel.id || row.message_id === null) continue;
      yield* adapter
        .edit(row.chat_id, row.message_id, `${row.text}\n\n${outcome}`)
        .pipe(Effect.ignore);
    }
  });

  const onAction = Effect.fn("Messaging.onAction")(function* (
    channel: NotificationChannelTarget,
    adapter: MessagingAdapter,
    event: Extract<InboundEvent, { readonly type: "action" }>,
  ) {
    const button = event.data.startsWith(BIND)
      ? "bind"
      : event.data.startsWith(APPROVE)
        ? "approve"
        : event.data.startsWith(DENY)
          ? "deny"
          : "unknown";
    yield* audit("inbound", channel, {
      chatId: event.chatId,
      senderId: event.senderId,
      command: `button:${button}`,
    });
    if (button === "approve" || button === "deny") {
      return yield* answer(
        channel,
        adapter,
        event,
        event.data.slice(APPROVE.length),
        button === "approve" ? "accept" : "decline",
      );
    }
    if (button === "bind") {
      const choice = yield* sql<{ readonly thread_id: string }>`SELECT thread_id
          FROM messaging_bind_choices WHERE token = ${event.data.slice(BIND.length)}
            AND channel_id = ${channel.id} AND chat_id = ${event.chatId}`;
      if (choice[0] === undefined) {
        return yield* adapter.acknowledge(event.actionId, "This button is no longer valid.");
      }
      const thread = yield* threadTitle(choice[0].thread_id);
      if (thread === null) return yield* adapter.acknowledge(event.actionId, "Thread not found.");
      yield* sql`DELETE FROM messaging_bind_choices
          WHERE channel_id = ${channel.id} AND chat_id = ${event.chatId}`;
      const now = yield* Clock.currentTimeMillis;
      yield* sql`UPDATE messaging_chats SET thread_id = ${thread.thread_id}, updated_at = ${now}
          WHERE channel_id = ${channel.id} AND chat_id = ${event.chatId}`;
      yield* audit("bound", channel, { chatId: event.chatId, threadId: thread.thread_id });
      yield* adapter.acknowledge(event.actionId, "Bound.");
      return yield* adapter
        .edit(event.chatId, event.messageId, `Bound to "${clip(thread.title, TITLE_CHARS)}".`)
        .pipe(Effect.ignore);
    }
    yield* adapter.acknowledge(event.actionId, "This button is no longer valid.");
  });

  /** Silence denies: prompts past their window are claimed, declined, and only then settled. */
  const expire = Effect.fn("Messaging.expire")(function* (
    channel: NotificationChannelTarget,
    adapter: MessagingAdapter,
  ) {
    const now = yield* Clock.currentTimeMillis;
    const due = yield* sql<{
      readonly thread_id: string;
      readonly request_id: string;
    }>`SELECT DISTINCT thread_id, request_id FROM messaging_approvals
        WHERE channel_id = ${channel.id} AND decision IS NULL
          AND (resolved_at IS NULL OR resolved_at <= ${now - CLAIM_STALE_MS})
          AND created_at <= ${now - APPROVAL_TIMEOUT_MS}`;
    for (const request of due) {
      const claimed = yield* claim(request.request_id, now);
      if (claimed.length === 0) continue;
      const pending = yield* pendingApproval(request.thread_id, request.request_id);
      const declined = yield* settle(
        request.request_id,
        now,
        pending === null
          ? Effect.succeed("decline" as const)
          : threads.respond(request.thread_id, request.request_id, "decline"),
      ).pipe(Effect.result);
      if (Result.isFailure(declined)) {
        // Released: the next pass tries again, so silence still never approves. Said once.
        if (!failedExpiries.has(request.request_id)) {
          failedExpiries.add(request.request_id);
          yield* Effect.logWarning("Messaging could not decline an expired approval; retrying", {
            channelId: channel.id,
            requestId: request.request_id,
            cause: declined.failure,
          });
          yield* audit("approval_expired", channel, {
            requestId: request.request_id,
            declined: false,
          });
        }
        continue;
      }
      failedExpiries.delete(request.request_id);
      if (pending !== null) {
        yield* audit("approval_expired", channel, {
          requestId: request.request_id,
          declined: true,
        });
      }
      const outcome =
        pending === null ? "Answered elsewhere." : "No answer in time, so it was denied.";
      for (const row of claimed) {
        if (row.channel_id !== channel.id || row.message_id === null) continue;
        yield* adapter
          .edit(row.chat_id, row.message_id, `${row.text}\n\n${outcome}`)
          .pipe(Effect.ignore);
      }
    }
  });

  const listen = Effect.fn("Messaging.listen")(
    function* (channel: NotificationChannelTarget) {
      const allowed = allowlist(channel);
      if (allowed.size === 0) {
        yield* audit("listen_refused", channel, { reason: "empty allowlist" });
        return yield* Effect.logWarning("Messaging channel has no allowed senders; not listening", {
          channelId: channel.id,
        });
      }
      const adapter = yield* adapterFor(channel);
      // Whatever the adapter holds open (Slack's socket) closes the moment the listener stops.
      if (adapter.close !== undefined) yield* Effect.addFinalizer(() => adapter.close!);
      const [stored] = yield* sql<{ readonly cursor: string | null }>`SELECT cursor
          FROM messaging_cursors WHERE channel_id = ${channel.id}`;
      let cursor = stored?.cursor ?? null;
      let failures = 0;
      for (;;) {
        // First in each pass, so deadlines hold while the chat app is unreachable.
        yield* expire(channel, adapter);
        const batch = yield* adapter.receive(cursor).pipe(Effect.result);
        if (Result.isFailure(batch) && batch.failure.fatal === true) {
          const reason = redactSecrets(batch.failure.reason);
          yield* audit("listen_refused", channel, { reason });
          return yield* Effect.logWarning("Messaging channel refused; not listening", {
            channelId: channel.id,
            reason,
          });
        }
        if (Result.isFailure(batch)) {
          failures += 1;
          if (failures === FAILURES_BEFORE_WARNING) {
            yield* Effect.logWarning("Messaging channel cannot reach its chat app", {
              channelId: channel.id,
              reason: redactSecrets(batch.failure.reason),
            });
          }
          yield* Effect.sleep(backoffMs(failures));
          continue;
        }
        failures = 0;
        for (const event of batch.success.events) {
          if (event.type === "refused" || !allowed.has(event.senderId) || !event.isPrivate) {
            // No reply: a stranger learns nothing, not even that the bot is listening.
            yield* audit("inbound_refused", channel, {
              chatId: event.chatId,
              senderId: event.senderId,
              ...(event.type === "refused" ? { reason: event.reason } : {}),
            });
            continue;
          }
          yield* (
            event.type === "text"
              ? onText(channel, adapter, event)
              : onAction(channel, adapter, event)
          ).pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("Messaging could not handle an update", { cause }),
            ),
          );
        }
        if (batch.success.cursor !== cursor) {
          cursor = batch.success.cursor;
          yield* sql`INSERT INTO messaging_cursors (channel_id, cursor) VALUES (${channel.id}, ${cursor})
              ON CONFLICT (channel_id) DO UPDATE SET cursor = excluded.cursor`;
        }
      }
    },
    (effect, channel) =>
      effect.pipe(
        Effect.scoped,
        Effect.catchCause((cause) =>
          Effect.logWarning("Messaging listener stopped", { channelId: channel.id, cause }),
        ),
      ),
  );

  const reconcile = Effect.fn("Messaging.reconcile")(
    function* (enabled: ReadonlyArray<NotificationChannelTarget>) {
      const wanted = new Set(enabled.map((channel) => channel.id));
      for (const [channelId] of Array.from(listeners)) {
        if (!wanted.has(channelId)) yield* FiberMap.remove(listeners, channelId);
      }
      for (const channel of enabled) {
        yield* FiberMap.run(listeners, channel.id, listen(channel), { onlyIfMissing: true });
      }
    },
    Effect.catchCause((cause) => Effect.logWarning("Messaging reconcile failed", { cause })),
  );

  /** One chat's copy of a notification; a bound chat gets the run's answer or approval buttons. */
  const sendToChat = Effect.fn("Messaging.sendToChat")(function* (
    channel: NotificationChannelTarget,
    adapter: MessagingAdapter,
    message: NotificationMessage,
    chat: { readonly chat_id: string; readonly thread_id: string | null },
  ) {
    let text = `${message.title}\n${message.body}`;
    const threadId =
      chat.thread_id !== null && chat.thread_id === message.threadId ? chat.thread_id : null;
    const runId = settledRunId(message);
    if (threadId !== null && runId !== null) {
      const reply = yield* runReply(threadId, runId);
      if (reply !== null && reply.trim() !== "") {
        text += `\n\n${clip(redactSecrets(reply.trim()), MAX_REPLY_TEXT)}`;
      }
    }
    const requestId = needsInputRequestId(message);
    const approval =
      threadId !== null && requestId !== null ? yield* pendingApproval(threadId, requestId) : null;
    if (threadId === null || requestId === null || approval === null) {
      return yield* adapter.send({ chatId: chat.chat_id, text });
    }
    if (approval.prompt !== "") {
      text += `\n\n${clip(redactSecrets(approval.prompt), MAX_PROMPT_TEXT)}`;
    }
    text += "\n\nNo answer within 5 minutes denies it.";
    const token = (yield* random.uuidV4()).replaceAll("-", "");
    yield* Effect.gen(function* () {
      // One prompt per request and chat; a retried delivery does not ask twice.
      const created = yield* sql`INSERT OR IGNORE INTO messaging_approvals ${sql.insert({
        token,
        channel_id: channel.id,
        chat_id: chat.chat_id,
        thread_id: threadId,
        request_id: requestId,
        text,
        created_at: yield* Clock.currentTimeMillis,
      })} RETURNING token`;
      if (created.length === 0) return;
      const sent = yield* adapter.send({
        chatId: chat.chat_id,
        text,
        buttons: [
          [
            { label: "Approve", data: `${APPROVE}${token}` },
            { label: "Deny", data: `${DENY}${token}` },
          ],
        ],
      });
      yield* sql`UPDATE messaging_approvals SET message_id = ${sent.messageId}
          WHERE token = ${token}`;
    }).pipe(
      // An unsent prompt asks again on the retry instead of being skipped, even when the
      // delivery timeout interrupted the send.
      Effect.onError(() =>
        sql`DELETE FROM messaging_approvals WHERE token = ${token} AND message_id IS NULL`.pipe(
          Effect.ignore,
        ),
      ),
    );
  });

  /** Outbound notifications reach every chat that has talked to the bot; bound chats get more. */
  const send = Effect.fn("Messaging.send")(
    function* (channel: NotificationChannelTarget, message: NotificationMessage) {
      const adapter = yield* adapterFor(channel);
      const chats = yield* sql<{
        readonly chat_id: string;
        readonly thread_id: string | null;
      }>`SELECT chat_id, thread_id FROM messaging_chats WHERE channel_id = ${channel.id}
          ORDER BY chat_id`;
      if (chats.length === 0) return yield* Effect.fail("no chat yet; message the bot first");
      // Before the chats, so a chat that fails every send cannot keep old records forever.
      yield* sql`DELETE FROM messaging_deliveries WHERE channel_id = ${channel.id}
          AND delivered_at < ${(yield* Clock.currentTimeMillis) - DELIVERY_KEPT_MS}`;
      const done = new Set(
        (yield* sql<{ readonly chat_id: string }>`SELECT chat_id FROM messaging_deliveries
            WHERE channel_id = ${channel.id} AND dedupe_id = ${message.dedupeId}`).map(
          (row) => row.chat_id,
        ),
      );
      const failures: Array<string> = [];
      for (const chat of chats) {
        const bound = chat.thread_id !== null && chat.thread_id === message.threadId;
        if (!bound && adapter.isThreadChat?.(chat.chat_id) === true) continue;
        if (done.has(chat.chat_id)) continue;
        // One chat that blocked the bot or hangs must not cost the others their copy.
        const sent = yield* sendToChat(channel, adapter, message, chat).pipe(
          Effect.timeout(CHAT_SEND_TIMEOUT),
          Effect.result,
        );
        if (Result.isFailure(sent)) {
          failures.push(redactSecrets(sent.failure.message));
          continue;
        }
        yield* sql`INSERT OR IGNORE INTO messaging_deliveries ${sql.insert({
          channel_id: channel.id,
          dedupe_id: message.dedupeId,
          chat_id: chat.chat_id,
          delivered_at: yield* Clock.currentTimeMillis,
        })}`;
      }
      // The outbox retries, and the retry skips the chats recorded above.
      if (failures.length > 0) return yield* Effect.fail(failures[0]!);
      yield* sql`DELETE FROM messaging_deliveries WHERE channel_id = ${channel.id}
          AND dedupe_id = ${message.dedupeId}`;
    },
    (effect) =>
      effect.pipe(
        Effect.mapError(
          (error) =>
            new NotificationDeliveryError({
              reason: typeof error === "string" ? error : redactSecrets(error.message),
            }),
        ),
      ),
  );

  const removed = Effect.fn("Messaging.removed")(
    function* (channel: NotificationChannelTarget) {
      if (channel.secretRef !== null) yield* secrets.remove(channel.secretRef).pipe(Effect.ignore);
      yield* sql`DELETE FROM messaging_chats WHERE channel_id = ${channel.id}`;
      yield* sql`DELETE FROM messaging_approvals WHERE channel_id = ${channel.id}`;
      yield* sql`DELETE FROM messaging_cursors WHERE channel_id = ${channel.id}`;
      yield* sql`DELETE FROM messaging_deliveries WHERE channel_id = ${channel.id}`;
      yield* sql`DELETE FROM messaging_bind_choices WHERE channel_id = ${channel.id}`;
    },
    Effect.catchCause((cause) =>
      Effect.logWarning("Could not clear a messaging channel", { cause }),
    ),
  );

  return {
    kind,
    send,
    reconcile,
    removed,
  } satisfies NotificationChannelDriver;
});

export const makeDriver = (
  app: MessagingApp,
  connect: (token: string, channel: NotificationChannelTarget) => MessagingAdapter,
) => Effect.flatMap(threadsPort, (threads) => makeDriverWith(app, connect, threads));
