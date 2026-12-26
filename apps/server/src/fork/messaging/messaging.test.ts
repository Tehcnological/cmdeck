import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { expect, it } from "@effect/vitest";
import { ProjectId, RunId, RuntimeRequestId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { MessagingError } from "@t3tools/contracts/fork";
import { MilestoneId } from "@t3tools/contracts/milestones";
import type { OrchestrationV2StoredEvent } from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import * as MilestoneHub from "../../milestones/MilestoneHub.ts";
import * as ThreadManagementService from "../../orchestration-v2/ThreadManagementService.ts";
import * as Sqlite from "../../persistence/Sqlite.ts";
import * as AuditLog from "../audit/AuditLog.ts";
import * as Notifications from "../notifications/Notifications.ts";
import { ServerSecretStore } from "../secrets/EncryptedSecretStore.ts";
import { type MessagingApp, makeDriverWith, type MessagingThreads, threadsPort } from "./driver.ts";
import {
  type InboundEvent,
  type MessagingAdapter,
  MessagingTransportError,
  type OutboundMessage,
} from "./MessagingAdapter.ts";
import { makeSlackAdapter, type SlackTransport } from "./slack.ts";
import { MessagingService } from "./MessagingService.ts";
import * as Messaging from "./MessagingService.ts";

// Built from parts so no literal token sits in the source.
const TOKEN = ["123456", "A".repeat(35)].join(":");
const OWNER = "42";
const STRANGER = "7";
// Shaped like a ThreadLaunchService id (encoded project id + UUID): longer than Telegram's
// 64-byte callback data.
const THREAD = `thread:${"cHJvamVjdC0".repeat(5)}:0f8fad5b-d9cb-469f-a165-70867728950e`;

let updates = 0;
const text = (senderId: string, body: string, isPrivate = true): InboundEvent => ({
  type: "text",
  eventId: String(++updates),
  chatId: senderId,
  senderId,
  senderName: `user-${senderId}`,
  isPrivate,
  text: body,
});

let actions = 0;
const press = (data: string, senderId = OWNER): InboundEvent => ({
  type: "action",
  actionId: `action-${++actions}`,
  chatId: senderId,
  senderId,
  isPrivate: true,
  messageId: "1",
  data,
});

/** A chat app whose long poll waits on `inbox` and which records everything the bot says. */
const makeFake = Effect.gen(function* () {
  const inbox = yield* Queue.unbounded<ReadonlyArray<InboundEvent>>();
  const sent = yield* Queue.unbounded<OutboundMessage>();
  const acks = yield* Queue.unbounded<string | undefined>();
  const turns = yield* Queue.unbounded<{
    readonly threadId: string;
    readonly text: string;
    readonly key: string | undefined;
  }>();
  const responses = yield* Queue.unbounded<{
    readonly requestId: string;
    readonly decision: string;
  }>();
  /** An approval prompt's send that never returns, as when the chat app stops answering. */
  const hung = yield* Queue.unbounded<string>();
  const edited = yield* Queue.unbounded<string>();
  /** A `respond` call that has started; it waits for `state.hold` if one is set. */
  const responding = yield* Queue.unbounded<string>();
  const state = {
    receives: 0,
    tokens: [] as Array<string>,
    edits: [] as Array<string>,
    /** Every poll fails, as when Telegram is unreachable. */
    down: false,
    /** Chats whose sends fail, as when a user blocked the bot. */
    failChats: new Set<string>(),
    /** Chats whose sends never return. */
    hangChats: new Set<string>(),
    hangPrompts: false,
    /** How many `respond` calls fail before one goes through. */
    respondFailures: 0,
    /** The approval policy turns every accept into a decline. */
    policyDeclines: false,
    /** The next `respond` waits for this before it dispatches. */
    hold: null as Deferred.Deferred<void> | null,
    /** Requests settled in CMDeck, which `respond` can no longer answer. */
    settled: new Set<string>(),
  };
  let messageIds = 0;
  const adapter: MessagingAdapter = {
    receive: (cursor) =>
      Effect.suspend(() => {
        state.receives += 1;
        return state.down
          ? Effect.fail(new MessagingTransportError({ reason: "Telegram is unreachable" }))
          : Queue.take(inbox).pipe(
              Effect.map((events) => ({ events, cursor: String(Number(cursor ?? 0) + 1) })),
            );
      }),
    send: (message) =>
      Effect.suspend(() => {
        if (state.failChats.has(message.chatId)) {
          return Effect.fail(new MessagingTransportError({ reason: "Telegram: Forbidden" }));
        }
        if (
          state.hangChats.has(message.chatId) ||
          (state.hangPrompts && message.buttons !== undefined)
        ) {
          return Queue.offer(hung, message.chatId).pipe(Effect.andThen(Effect.never));
        }
        return Queue.offer(sent, message).pipe(Effect.as({ messageId: String(++messageIds) }));
      }),
    edit: (_chatId, _messageId, body) =>
      Effect.sync(() => void state.edits.push(body)).pipe(
        Effect.andThen(Queue.offer(edited, body)),
        Effect.asVoid,
      ),
    acknowledge: (_actionId, body) => Queue.offer(acks, body).pipe(Effect.asVoid),
  };
  const threads: MessagingThreads = {
    send: (threadId, body, key) =>
      Queue.offer(turns, { threadId, text: body, key }).pipe(Effect.asVoid),
    respond: (_threadId, requestId, decision) =>
      Effect.gen(function* () {
        yield* Queue.offer(responding, requestId);
        const hold = state.hold;
        state.hold = null;
        if (hold !== null) yield* Deferred.await(hold);
        if (state.respondFailures > 0 || state.settled.has(requestId)) {
          state.respondFailures = Math.max(0, state.respondFailures - 1);
          return yield* new MessagingError({ reason: "unavailable" });
        }
        yield* Queue.offer(responses, { requestId, decision });
        return state.policyDeclines ? ("decline" as const) : decision;
      }),
  };
  return {
    inbox,
    sent,
    acks,
    turns,
    responses,
    responding,
    hung,
    edited,
    state,
    adapter,
    threads,
  };
});
type Fake = Effect.Success<typeof makeFake>;

const TELEGRAM: MessagingApp = { kind: "telegram", name: "Telegram", commandPrefix: "/" };
const SLACK: MessagingApp = { kind: "slack", name: "Slack", commandPrefix: "" };

type Connect = (
  token: string,
  channel: Notifications.NotificationChannelTarget,
) => MessagingAdapter;

const run = <A, E>(
  body: (
    fake: Fake,
  ) => Effect.Effect<
    A,
    E,
    | MessagingService
    | Notifications.Notifications
    | MilestoneHub.MilestoneHub
    | SqlClient.SqlClient
    | ServerSecretStore
  >,
  app: MessagingApp = TELEGRAM,
  connectWith?: Connect,
) =>
  Effect.gen(function* () {
    const fake = yield* makeFake;
    const secrets = new Map<string, Uint8Array>();
    const notifications = Layer.unwrap(
      makeDriverWith(
        app,
        connectWith ??
          ((token) => {
            fake.state.tokens.push(token);
            return fake.adapter;
          }),
        fake.threads,
      ).pipe(Effect.map((driver) => Notifications.layerWithDrivers([driver]))),
    );
    return yield* body(fake).pipe(
      Effect.provide(
        Messaging.layer.pipe(
          Layer.provideMerge(notifications),
          Layer.provideMerge(
            Layer.mock(ServerSecretStore)({
              get: (name) => Effect.sync(() => Option.fromNullishOr(secrets.get(name))),
              set: (name, value) => Effect.sync(() => void secrets.set(name, value)),
              remove: (name) => Effect.sync(() => void secrets.delete(name)),
            }),
          ),
          Layer.provideMerge(MilestoneHub.layer),
          Layer.provideMerge(AuditLog.layerService),
          Layer.provideMerge(Sqlite.layerMemory),
          Layer.provideMerge(NodeCrypto.layer),
        ),
      ),
    );
  });

const seedThread = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`INSERT INTO orchestration_v2_projection_threads (thread_id, project_id, title,
      default_provider, runtime_mode, interaction_mode, created_at, updated_at, payload_json)
    VALUES (${THREAD}, 'project-1', 'Fix the build', 'codex', 'full-access', 'default',
      '2026-11-28T00:00:00.000Z', '2026-11-28T00:00:00.000Z', '{}')`;
});

const seedApproval = (requestId: string, prompt: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`INSERT INTO orchestration_v2_projection_runtime_requests (runtime_request_id,
        thread_id, node_id, kind, status, created_at, payload_json)
      VALUES (${requestId}, ${THREAD}, 'node-1', 'command', 'pending',
        '2026-11-28T00:00:00.000Z', '{}')`;
    yield* sql`INSERT INTO orchestration_v2_projection_turn_items (turn_item_id, thread_id,
        node_id, ordinal, type, status, updated_at, payload_json)
      VALUES (${`item-${requestId}`}, ${THREAD}, 'node-1', 1, 'approval_request', 'pending',
        '2026-11-28T00:00:00.000Z', ${JSON.stringify({ requestId, prompt })})`;
    yield* (yield* MilestoneHub.MilestoneHub).publish({
      id: MilestoneId.make(`thread.needs_input:${requestId}`),
      occurredAt: "2026-11-28T00:00:00.000Z",
      projectId: ProjectId.make("project-1"),
      threadId: ThreadId.make(THREAD),
      parentThreadId: null,
      actor: { type: "agent" },
      isSubagentChild: false,
      type: "thread.needs_input",
      requestId: RuntimeRequestId.make(requestId),
      kind: "approval",
    });
  });

const connect = (allowedUserIds: ReadonlyArray<string> = [OWNER]) =>
  Effect.flatMap(MessagingService, (service) =>
    service.connect({ kind: "telegram", name: "Phone", token: TOKEN, allowedUserIds }),
  );

/** Connects and binds the owner's chat to the thread through the bot's own /bind picker. */
const connectAndBind = (fake: Fake, allowedUserIds: ReadonlyArray<string> = [OWNER]) =>
  Effect.gen(function* () {
    yield* seedThread;
    const channelId = yield* connect(allowedUserIds);
    yield* Queue.offer(fake.inbox, [text(OWNER, "/bind")]);
    const picker = yield* Queue.take(fake.sent);
    const data = picker.buttons?.flat().map((button) => button.data) ?? [];
    expect(data).toHaveLength(1);
    expect(Buffer.byteLength(data[0]!)).toBeLessThanOrEqual(64);
    yield* Queue.offer(fake.inbox, [press(data[0]!)]);
    expect(yield* Queue.take(fake.acks)).toBe("Bound.");
    expect(yield* Queue.take(fake.edited)).toBe('Bound to "Fix the build".');
    return channelId;
  });

const auditKinds = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ readonly kind: string }>`SELECT kind FROM audit_events ORDER BY seq`;
  return rows.map((row) => row.kind);
});

it.effect("a stranger gets no reply and an audit row; the owner's text becomes a turn", () =>
  run((fake) =>
    Effect.gen(function* () {
      yield* connectAndBind(fake);
      expect(fake.state.tokens).toEqual([TOKEN]);

      yield* Queue.offer(fake.inbox, [
        text(STRANGER, "hello"),
        press(`bind:${THREAD}`, STRANGER),
        // The owner, but in a group where others would read the replies.
        text(OWNER, "in a group", false),
        text(OWNER, "check @secrets.env and run $deploy /ship"),
      ]);
      const turn = yield* Queue.take(fake.turns);
      expect(turn.threadId).toBe(THREAD);
      expect(turn.text).toBe("check @⁠secrets.env and run $⁠deploy /⁠ship");
      expect((yield* Queue.take(fake.sent)).text).toBe('Sent to "Fix the build".');
      // The only replies went to the owner's chat.
      expect(yield* Queue.size(fake.sent)).toBe(0);
      expect(yield* Queue.size(fake.acks)).toBe(0);
      expect(
        (yield* auditKinds).filter((kind) => kind === "messaging.inbound_refused"),
      ).toHaveLength(3);
    }),
  ),
);

it.effect("an approval button resolves exactly its request, once; a forged one resolves none", () =>
  run((fake) =>
    Effect.gen(function* () {
      yield* connectAndBind(fake);
      yield* seedApproval("request-1", "rm -rf build");
      const prompt = yield* Queue.take(fake.sent);
      expect(prompt.text).toContain("rm -rf build");
      const [approve, deny] = prompt.buttons?.[0] ?? [];
      expect(approve?.data).toMatch(/^ok:[0-9a-f]{32}$/);
      expect(deny?.data).toBe(`no:${approve?.data.slice(3)}`);

      yield* Queue.offer(fake.inbox, [press("ok:request-1"), press("ok:")]);
      expect(yield* Queue.take(fake.acks)).toBe("This request is no longer open.");
      expect(yield* Queue.take(fake.acks)).toBe("This request is no longer open.");
      // The stranger's press of the real button is refused before it is read.
      yield* Queue.offer(fake.inbox, [press(approve!.data, STRANGER)]);
      yield* Queue.offer(fake.inbox, [press(approve!.data), press(deny!.data)]);
      expect(yield* Queue.take(fake.acks)).toBe("Approved from Telegram.");
      expect(yield* Queue.take(fake.acks)).toBe("Already answered.");
      expect(yield* Queue.takeAll(fake.responses)).toEqual([
        { requestId: "request-1", decision: "accept" },
      ]);
      expect(fake.state.edits.at(-1)).toMatch(/rm -rf build[\s\S]*Approved from Telegram\.$/);
    }),
  ),
);

it.effect("silence denies: an unanswered prompt is declined once its window passes", () =>
  run((fake) =>
    Effect.gen(function* () {
      yield* connectAndBind(fake);
      yield* seedApproval("request-2", "git push --force");
      const prompt = yield* Queue.take(fake.sent);
      expect(prompt.text).toContain("No answer within 5 minutes denies it.");

      yield* TestClock.adjust("6 minutes");
      // Expiry runs after each poll; an empty batch is a poll that found nothing.
      yield* Queue.offer(fake.inbox, []);
      expect(yield* Queue.take(fake.responses)).toEqual({
        requestId: "request-2",
        decision: "decline",
      });
      yield* Queue.offer(fake.inbox, [press(prompt.buttons![0]![0]!.data)]);
      expect(yield* Queue.take(fake.acks)).toBe("This request is no longer open.");
      expect(yield* Queue.size(fake.responses)).toBe(0);
      expect(yield* auditKinds).toContain("messaging.approval_expired");
    }),
  ),
);

it.effect("silence denies even while the chat app cannot be reached", () =>
  run((fake) =>
    Effect.gen(function* () {
      yield* connectAndBind(fake);
      yield* seedApproval("request-u", "deploy prod");
      yield* Queue.take(fake.sent);

      fake.state.down = true;
      // The poll in flight returns; every later one fails and backs off.
      yield* Queue.offer(fake.inbox, []);
      yield* TestClock.adjust("6 minutes");
      expect(yield* Queue.take(fake.responses)).toEqual({
        requestId: "request-u",
        decision: "decline",
      });
    }),
  ),
);

it.effect("an accept the approval policy turns down is reported as denied", () =>
  run((fake) =>
    Effect.gen(function* () {
      fake.state.policyDeclines = true;
      yield* connectAndBind(fake);
      yield* seedApproval("request-p", "rm -rf build");
      const prompt = yield* Queue.take(fake.sent);
      yield* Queue.offer(fake.inbox, [press(prompt.buttons![0]![0]!.data)]);
      expect(yield* Queue.take(fake.acks)).toBe("Your approval policy denied it.");
      expect(fake.state.edits.at(-1)).toMatch(/Your approval policy denied it\.$/);
    }),
  ),
);

it.effect("an answer that could not be dispatched leaves the request open to another press", () =>
  run((fake) =>
    Effect.gen(function* () {
      yield* connectAndBind(fake);
      yield* seedApproval("request-r", "deploy prod");
      const approve = (yield* Queue.take(fake.sent)).buttons![0]![0]!.data;

      fake.state.respondFailures = 1;
      yield* Queue.offer(fake.inbox, [press(approve)]);
      expect(yield* Queue.take(fake.acks)).toBe(
        "Could not answer it; it may be settled in CMDeck already.",
      );
      yield* Queue.offer(fake.inbox, [press(approve)]);
      expect(yield* Queue.take(fake.acks)).toBe("Approved from Telegram.");
      expect(yield* Queue.takeAll(fake.responses)).toEqual([
        { requestId: "request-r", decision: "accept" },
      ]);
    }),
  ),
);

it.effect("an expiry whose decline could not be dispatched declines on the next pass", () =>
  run((fake) =>
    Effect.gen(function* () {
      yield* connectAndBind(fake);
      yield* seedApproval("request-e", "git push --force");
      yield* Queue.take(fake.sent);

      fake.state.respondFailures = 2;
      yield* TestClock.adjust("6 minutes");
      yield* Queue.offerAll(fake.inbox, [[], [], []]);
      expect(yield* Queue.take(fake.responses)).toEqual({
        requestId: "request-e",
        decision: "decline",
      });
      expect(yield* Queue.take(fake.edited)).toMatch(/No answer in time, so it was denied\.$/);
      // The first failure is audited once; the later retry that went through is audited too.
      const sql = yield* SqlClient.SqlClient;
      const expired = yield* sql<{ readonly detail_json: string }>`SELECT detail_json
          FROM audit_events WHERE kind = 'messaging.approval_expired' ORDER BY seq`;
      expect(expired.map((row) => JSON.parse(row.detail_json).declined)).toEqual([false, true]);
    }),
  ),
);

const approvalRows = (requestId: string) =>
  Effect.flatMap(
    SqlClient.SqlClient,
    (sql) =>
      sql<{
        readonly resolved_at: number | null;
        readonly decision: string | null;
      }>`SELECT resolved_at, decision FROM messaging_approvals WHERE request_id = ${requestId}`,
  );

it.effect("disabling the channel while an answer is dispatching releases its claim", () =>
  run((fake) =>
    Effect.gen(function* () {
      const notifications = yield* Notifications.Notifications;
      const channelId = yield* connectAndBind(fake);
      yield* seedApproval("request-d", "deploy prod");
      const approve = (yield* Queue.take(fake.sent)).buttons![0]![0]!.data;

      fake.state.hold = yield* Deferred.make<void>();
      yield* Queue.offer(fake.inbox, [press(approve)]);
      expect(yield* Queue.take(fake.responding)).toBe("request-d");
      expect((yield* approvalRows("request-d"))[0]?.resolved_at).not.toBeNull();

      yield* notifications.setChannelEnabled({ channelId, enabled: false });
      expect(yield* approvalRows("request-d")).toEqual([{ resolved_at: null, decision: null }]);
    }),
  ),
);

it.effect("an answer still dispatching when its claim goes stale is fenced out by expiry", () =>
  Effect.gen(function* () {
    const second = yield* makeFake;
    const secondToken = ["654321", "B".repeat(35)].join(":");
    let first: MessagingAdapter | undefined;
    yield* run(
      (fake) =>
        Effect.gen(function* () {
          first = fake.adapter;
          yield* connectAndBind(fake);
          // A second channel whose chat is bound to the same thread, so it prompts too.
          const secondId = yield* Effect.flatMap(MessagingService, (service) =>
            service.connect({
              kind: "telegram",
              name: "Tablet",
              token: secondToken,
              allowedUserIds: [OWNER],
            }),
          );
          const sql = yield* SqlClient.SqlClient;
          yield* sql`INSERT INTO messaging_chats (channel_id, chat_id, label, thread_id, updated_at)
              VALUES (${secondId}, ${OWNER}, 'owner', ${THREAD}, 0)`;
          yield* seedApproval("request-x", "deploy prod");
          const approve = (yield* Queue.take(fake.sent)).buttons![0]![0]!.data;
          yield* Queue.take(second.sent);

          yield* TestClock.adjust("270 seconds");
          const hold = yield* Deferred.make<void>();
          fake.state.hold = hold;
          yield* Queue.offer(fake.inbox, [press(approve)]);
          yield* Queue.take(fake.responding);

          // The press's claim is stale and the prompt past its window: the other channel expires it.
          yield* TestClock.adjust("61 seconds");
          yield* Queue.offer(second.inbox, []);
          expect(yield* Queue.take(fake.responses)).toEqual({
            requestId: "request-x",
            decision: "decline",
          });
          expect(yield* Queue.take(second.edited)).toMatch(/denied\.$/);

          // The orchestrator refuses an answer to a request that is no longer pending.
          fake.state.respondFailures = 1;
          yield* Deferred.succeed(hold, undefined);
          expect(yield* Queue.take(fake.acks)).toBe(
            "Could not answer it; it may be settled in CMDeck already.",
          );
          expect(fake.state.edits.some((edit) => edit.endsWith("Approved from Telegram."))).toBe(
            false,
          );
          const rows = yield* approvalRows("request-x");
          expect(rows.map((row) => row.decision)).toEqual(["decline", "decline"]);
        }),
      TELEGRAM,
      (token) => (token === secondToken ? second.adapter : first!),
    );
  }),
);

it.effect("an answer that took effect while expiry held its stale claim stays recorded", () =>
  Effect.gen(function* () {
    const second = yield* makeFake;
    const secondToken = ["654321", "B".repeat(35)].join(":");
    let first: MessagingAdapter | undefined;
    yield* run(
      (fake) =>
        Effect.gen(function* () {
          first = fake.adapter;
          yield* connectAndBind(fake);
          const secondId = yield* Effect.flatMap(MessagingService, (service) =>
            service.connect({
              kind: "telegram",
              name: "Tablet",
              token: secondToken,
              allowedUserIds: [OWNER],
            }),
          );
          const sql = yield* SqlClient.SqlClient;
          yield* sql`INSERT INTO messaging_chats (channel_id, chat_id, label, thread_id, updated_at)
              VALUES (${secondId}, ${OWNER}, 'owner', ${THREAD}, 0)`;
          yield* seedApproval("request-y", "deploy prod");
          const approve = (yield* Queue.take(fake.sent)).buttons![0]![0]!.data;
          yield* Queue.take(second.sent);

          yield* TestClock.adjust("270 seconds");
          const pressHold = yield* Deferred.make<void>();
          fake.state.hold = pressHold;
          yield* Queue.offer(fake.inbox, [press(approve)]);
          yield* Queue.take(fake.responding);

          // The press's claim goes stale and the other channel's expiry takes it.
          yield* TestClock.adjust("61 seconds");
          const expiryHold = yield* Deferred.make<void>();
          fake.state.hold = expiryHold;
          yield* Queue.offer(second.inbox, []);
          yield* Queue.take(fake.responding);

          // The press's accept lands first, so the orchestrator refuses the expiry's decline.
          yield* Deferred.succeed(pressHold, undefined);
          expect(yield* Queue.take(fake.acks)).toBe("Approved from Telegram.");
          expect(yield* Queue.take(fake.edited)).toMatch(/Approved from Telegram\.$/);
          fake.state.settled.add("request-y");
          yield* Deferred.succeed(expiryHold, undefined);
          // A reply on the second channel means its expiry pass has finished.
          yield* Queue.offer(second.inbox, [text(OWNER, "/help")]);
          yield* Queue.take(second.sent);
          const rows = yield* approvalRows("request-y");
          expect(rows.map((row) => row.decision)).toEqual(["accept", "accept"]);

          // A later pass does not rewrite the answered prompt to "Answered elsewhere."
          yield* sql`UPDATE orchestration_v2_projection_runtime_requests SET status = 'resolved'
              WHERE runtime_request_id = 'request-y'`;
          // An expiry pass runs between the two polls.
          yield* Queue.offerAll(fake.inbox, [[], [text(OWNER, "/help")]]);
          yield* Queue.take(fake.sent);
          expect(fake.state.edits.at(-1)).toMatch(/Approved from Telegram\.$/);
        }),
      TELEGRAM,
      (token) => (token === secondToken ? second.adapter : first!),
    );
  }),
);

it.effect("an answer whose request was settled in CMDeck meanwhile reports a failure", () =>
  run((fake) =>
    Effect.gen(function* () {
      yield* connectAndBind(fake);
      yield* seedApproval("request-c", "deploy prod");
      const [approve, deny] = (yield* Queue.take(fake.sent)).buttons![0]!;

      const hold = yield* Deferred.make<void>();
      fake.state.hold = hold;
      yield* Queue.offer(fake.inbox, [press(approve!.data), press(deny!.data)]);
      yield* Queue.take(fake.responding);
      fake.state.settled.add("request-c");
      yield* Deferred.succeed(hold, undefined);

      const failed = "Could not answer it; it may be settled in CMDeck already.";
      expect(yield* Queue.take(fake.acks)).toBe(failed);
      // The first claim was released, so the second press tried and failed too.
      expect(yield* Queue.take(fake.acks)).toBe(failed);
      expect(yield* Queue.size(fake.responses)).toBe(0);
      expect(yield* approvalRows("request-c")).toEqual([{ resolved_at: null, decision: null }]);
    }),
  ),
);

it.effect("an approval prompt cut off by the delivery timeout is asked again on the retry", () =>
  run((fake) =>
    Effect.gen(function* () {
      yield* connectAndBind(fake);
      fake.state.hangPrompts = true;
      yield* seedApproval("request-h", "deploy prod");
      expect(yield* Queue.take(fake.hung)).toBe(OWNER);
      // Past the outbox's send timeout, which interrupts the send.
      yield* TestClock.adjust("31 seconds");

      fake.state.hangPrompts = false;
      yield* TestClock.adjust("1 minute");
      const prompt = yield* Queue.take(fake.sent);
      expect(prompt.chatId).toBe(OWNER);
      expect(prompt.buttons?.[0]?.map((button) => button.label)).toEqual(["Approve", "Deny"]);
    }),
  ),
);

it.effect("a chat that cannot be reached does not cost the other chats their copy", () =>
  run((fake) =>
    Effect.gen(function* () {
      // "41" sorts before the owner's chat, so it is tried first.
      yield* connectAndBind(fake, [OWNER, "41"]);
      yield* Queue.offer(fake.inbox, [text("41", "/help")]);
      expect((yield* Queue.take(fake.sent)).chatId).toBe("41");

      fake.state.failChats.add("41");
      yield* seedApproval("request-f", "deploy prod");
      const prompt = yield* Queue.take(fake.sent);
      expect(prompt.chatId).toBe(OWNER);
      expect(prompt.buttons).toHaveLength(1);
    }),
  ),
);

it.effect("delivery records older than a day go even while one chat fails every send", () =>
  run((fake) =>
    Effect.gen(function* () {
      const channelId = yield* connectAndBind(fake, [OWNER, "41"]);
      yield* Queue.offer(fake.inbox, [text("41", "/help")]);
      yield* Queue.take(fake.sent);
      const sql = yield* SqlClient.SqlClient;
      // A day and an hour before the test clock's start.
      yield* sql`INSERT INTO messaging_deliveries (channel_id, dedupe_id, chat_id, delivered_at)
          VALUES (${channelId}, 'old', ${OWNER}, ${-25 * 60 * 60 * 1000})`;

      fake.state.failChats.add("41");
      yield* seedApproval("request-o", "deploy prod");
      expect((yield* Queue.take(fake.sent)).chatId).toBe(OWNER);
      const old = yield* sql`SELECT 1 FROM messaging_deliveries WHERE dedupe_id = 'old'`;
      expect(old).toHaveLength(0);
    }),
  ),
);

it.effect(
  "a bound chat that missed its prompt fails the send; the retry reaches only that chat",
  () =>
    run((fake) =>
      Effect.gen(function* () {
        yield* connectAndBind(fake, [OWNER, "41"]);
        yield* Queue.offer(fake.inbox, [text("41", "/help")]);
        yield* Queue.take(fake.sent);

        // "41" gets its plain copy; the bound chat's prompt fails, as on a rate limit.
        fake.state.failChats.add(OWNER);
        yield* seedApproval("request-b", "deploy prod");
        const copy = yield* Queue.take(fake.sent);
        expect(copy.chatId).toBe("41");
        expect(copy.buttons).toBeUndefined();

        fake.state.failChats.delete(OWNER);
        yield* TestClock.adjust("1 minute");
        const prompt = yield* Queue.take(fake.sent);
        expect(prompt.chatId).toBe(OWNER);
        expect(prompt.buttons?.[0]?.map((button) => button.label)).toEqual(["Approve", "Deny"]);
        expect(yield* Queue.size(fake.sent)).toBe(0);
      }),
    ),
);

it.effect("a chat whose send hangs does not hold up the next chat's prompt", () =>
  run((fake) =>
    Effect.gen(function* () {
      yield* connectAndBind(fake, [OWNER, "41"]);
      yield* Queue.offer(fake.inbox, [text("41", "/help")]);
      yield* Queue.take(fake.sent);

      fake.state.hangChats.add("41");
      yield* seedApproval("request-g", "deploy prod");
      expect(yield* Queue.take(fake.hung)).toBe("41");
      // Well inside the outbox's own send timeout.
      yield* TestClock.adjust("11 seconds");
      const prompt = yield* Queue.take(fake.sent);
      expect(prompt.chatId).toBe(OWNER);
      expect(prompt.buttons).toHaveLength(1);

      // The retry tries the hung chat again and does not ask the owner twice.
      yield* TestClock.adjust("1 minute");
      expect(yield* Queue.take(fake.hung)).toBe("41");
      expect(yield* Queue.size(fake.sent)).toBe(0);
    }),
  ),
);

it.effect("a replayed update reaches the thread under the same key", () =>
  run((fake) =>
    Effect.gen(function* () {
      const channelId = yield* connectAndBind(fake);
      const update = text(OWNER, "run the tests");
      yield* Queue.offer(fake.inbox, [update]);
      yield* Queue.offer(fake.inbox, [update]);
      const first = yield* Queue.take(fake.turns);
      const second = yield* Queue.take(fake.turns);
      expect(first.key).toBe(`${channelId}:${update.type === "text" ? update.eventId : ""}`);
      expect(second.key).toBe(first.key);
    }),
  ),
);

const settleRun = (runId: string) =>
  Effect.flatMap(MilestoneHub.MilestoneHub, (hub) =>
    hub.publish({
      id: MilestoneId.make(`thread.run_settled:${runId}`),
      occurredAt: "2026-11-28T00:00:00.000Z",
      projectId: ProjectId.make("project-1"),
      threadId: ThreadId.make(THREAD),
      parentThreadId: null,
      actor: { type: "agent" },
      isSubagentChild: false,
      type: "thread.run_settled",
      runId: RunId.make(runId),
      outcome: "completed",
    }),
  );

it.effect("a run's notification carries that run's answer, never a later run's", () =>
  run((fake) =>
    Effect.gen(function* () {
      yield* connectAndBind(fake);
      const sql = yield* SqlClient.SqlClient;
      for (const [id, runId, body, at] of [
        ["message-1", "run-1", "First answer.", "2026-11-28T00:01:00.000Z"],
        ["message-2", "run-2", "Second answer.", "2026-11-28T00:02:00.000Z"],
      ] as const) {
        yield* sql`INSERT INTO orchestration_v2_projection_messages (message_id, thread_id, run_id,
            role, streaming, created_at, updated_at, payload_json)
          VALUES (${id}, ${THREAD}, ${runId}, 'assistant', 0, ${at}, ${at},
            ${JSON.stringify({ text: body })})`;
      }

      yield* settleRun("run-1");
      const first = (yield* Queue.take(fake.sent)).text;
      expect(first).toContain("First answer.");
      expect(first).not.toContain("Second answer.");

      // A run that gave no answer does not repeat an earlier one.
      yield* settleRun("run-3");
      expect((yield* Queue.take(fake.sent)).text).toBe("Run completed\nFix the build");
    }),
  ),
);

it.effect("the thread port keys replays alike and reports the decision that took effect", () =>
  Effect.gen(function* () {
    const commands: Array<{ readonly commandId: string; readonly messageId: string }> = [];
    const declined = {
      sequence: 1,
      commandId: null,
      event: { type: "runtime-request.updated", payload: { id: "request-1", decision: "decline" } },
    } as unknown as OrchestrationV2StoredEvent;
    const disabled = new ThreadManagementService.ThreadManagementProviderInstanceDisabledError({
      projectId: ProjectId.make("project-1"),
      instanceId: ProviderInstanceId.make("codex"),
    });
    const threads = yield* threadsPort.pipe(
      Effect.provide(
        Layer.mock(ThreadManagementService.ThreadManagementService)({
          sendToThread: (input) =>
            Effect.sync(() => {
              commands.push({ commandId: input.commandId, messageId: input.messageId });
              return {} as unknown as ThreadManagementService.ThreadManagementSendResult;
            }),
          dispatch: (command) =>
            command.type === "runtime-request.respond" && command.requestId === "request-3"
              ? Effect.fail(disabled)
              : Effect.succeed({ sequence: 1, storedEvents: [declined] }),
        }),
      ),
    );
    yield* seedThread;
    yield* threads.send(THREAD, "hello", "channel-1:500");
    yield* threads.send(THREAD, "hello", "channel-1:500");
    expect(commands).toHaveLength(2);
    expect(commands[1]).toEqual(commands[0]);
    expect(commands[0]?.commandId).toBe("messaging:channel-1:500");

    expect(yield* threads.respond(THREAD, "request-1", "accept")).toBe("decline");
    expect(yield* threads.respond(THREAD, "request-2", "accept")).toBe("accept");
    // The cause survives, so a decline that keeps failing can say why.
    const failed = yield* threads.respond(THREAD, "request-3", "decline").pipe(Effect.flip);
    expect(failed.reason).toBe("unavailable");
    expect(failed.cause).toBe(disabled);
  }).pipe(Effect.provide(Layer.mergeAll(Sqlite.layerMemory, NodeCrypto.layer))),
);

it.effect("disabling stops polling at once, enabling resumes, deleting drops the token", () =>
  run((fake) =>
    Effect.gen(function* () {
      const notifications = yield* Notifications.Notifications;
      const secrets = yield* ServerSecretStore;
      const channelId = yield* connectAndBind(fake);
      yield* Queue.offer(fake.inbox, [text(OWNER, "/help")]);
      yield* Queue.take(fake.sent);
      const polls = fake.state.receives;

      yield* notifications.setChannelEnabled({ channelId, enabled: false });
      yield* Queue.offer(fake.inbox, [text(OWNER, "while off")]);
      yield* TestClock.adjust("1 hour");
      expect(fake.state.receives).toBe(polls);
      expect(yield* Queue.size(fake.inbox)).toBe(1);

      yield* notifications.setChannelEnabled({ channelId, enabled: true });
      expect((yield* Queue.take(fake.sent)).text).toBe('Sent to "Fix the build".');

      const sql = yield* SqlClient.SqlClient;
      const [row] = yield* sql<{ readonly secret_ref: string }>`SELECT secret_ref
          FROM notification_channels WHERE channel_id = ${channelId}`;
      expect(row?.secret_ref).toMatch(/^messaging-telegram-/);
      expect(Option.isSome(yield* secrets.get(row!.secret_ref))).toBe(true);
      yield* notifications.removeChannel(channelId);
      expect(Option.isNone(yield* secrets.get(row!.secret_ref))).toBe(true);
      expect(yield* sql`SELECT chat_id FROM messaging_chats`).toEqual([]);
    }),
  ),
);

it.effect("refuses an empty allowlist, a malformed sender id and a malformed token", () =>
  run(() =>
    Effect.gen(function* () {
      const service = yield* MessagingService;
      const reasons: Array<MessagingError["reason"]> = [];
      for (const input of [
        { allowedUserIds: [" ", ""], token: TOKEN },
        { allowedUserIds: ["@owner"], token: TOKEN },
        { allowedUserIds: [OWNER], token: "not-a-token" },
      ]) {
        const error = yield* service
          .connect({ kind: "telegram", name: "Phone", ...input })
          .pipe(Effect.flip);
        reasons.push(error.reason);
      }
      expect(reasons).toEqual(["empty_allowlist", "invalid_sender_id", "invalid_token"]);
      const sql = yield* SqlClient.SqlClient;
      expect(yield* sql`SELECT channel_id FROM notification_channels`).toEqual([]);
    }),
  ),
);

// Built from parts so no literal token sits in the source.
const SLACK_BOT = ["xoxb", "1", "2", "B".repeat(24)].join("-");
const SLACK_APP = ["xapp", "1", "A1", "C".repeat(40)].join("-");
const SLACK_OWNER = "U0OWNER";
const SLACK_DM = "D0OWNER";

/** A Slack workspace: frames queued in `frames` arrive on the socket; Web API posts land in `posts`. */
const makeSlackFake = (auth: Readonly<Record<string, unknown>> = {}) =>
  Effect.gen(function* () {
    const frames = yield* Queue.unbounded<string>();
    const posts = yield* Queue.unbounded<{
      readonly method: string;
      readonly params: Readonly<Record<string, unknown>>;
    }>();
    const state = { connects: 0, opens: 0, closes: 0, acks: [] as Array<string> };
    let ts = 0;
    const transport: SlackTransport = {
      call: (method, _token, params) =>
        Effect.gen(function* () {
          if (method === "auth.test") return { ok: true, ...auth };
          if (method === "apps.connections.open") {
            state.connects += 1;
            return { ok: true, url: "wss://socket.invalid/link" };
          }
          yield* Queue.offer(posts, { method, params });
          return { ok: true, ts: `100.${++ts}` };
        }),
      open: () =>
        Effect.acquireRelease(
          Effect.sync(() => {
            state.opens += 1;
            return {
              pull: Queue.take(frames).pipe(Effect.map((frame) => [frame])),
              send: (frame: string) => Effect.sync(() => void state.acks.push(frame)),
            };
          }),
          () => Effect.sync(() => void (state.closes += 1)),
        ),
    };
    const connectWith: Connect = (secret, channel) =>
      makeSlackAdapter(transport, secret, channel.config);
    return { frames, posts, state, connectWith };
  });

let envelopes = 0;
const envelope = (type: string, payload: unknown) =>
  JSON.stringify({ envelope_id: `env-${++envelopes}`, type, payload });
const slackText = (
  user: string,
  body: string,
  options: { readonly channel?: string; readonly enterpriseId?: string } = {},
) =>
  envelope("events_api", {
    enterprise_id: options.enterpriseId ?? null,
    event: {
      type: "message",
      user,
      channel: options.channel ?? SLACK_DM,
      channel_type: (options.channel ?? SLACK_DM).startsWith("D") ? "im" : "channel",
      text: body,
      ts: "1.1",
    },
  });
const slackPress = (value: string, channel = SLACK_DM) =>
  envelope("interactive", {
    type: "block_actions",
    user: { id: SLACK_OWNER },
    channel: { id: channel },
    message: { ts: "100.1" },
    actions: [{ value }],
  });
const buttonValues = (params: Readonly<Record<string, unknown>>) =>
  (
    (params.blocks ?? []) as ReadonlyArray<{
      readonly elements?: ReadonlyArray<{ readonly value: string }>;
    }>
  ).flatMap((block) => block.elements?.map((element) => element.value) ?? []);

const connectSlack = (allowedEnterpriseIds?: ReadonlyArray<string>) =>
  Effect.flatMap(MessagingService, (service) =>
    service.connect({
      kind: "slack",
      name: "Slack",
      token: SLACK_BOT,
      appToken: SLACK_APP,
      allowedUserIds: [SLACK_OWNER],
      ...(allowedEnterpriseIds === undefined ? {} : { allowedEnterpriseIds }),
    }),
  );

it.effect(
  "Slack acks every envelope, refuses strangers and channel buttons, approves in a DM",
  () =>
    Effect.gen(function* () {
      const slack = yield* makeSlackFake();
      yield* run(
        (fake) =>
          Effect.gen(function* () {
            yield* seedThread;
            yield* connectSlack();
            yield* Queue.offerAll(slack.frames, [
              JSON.stringify({ type: "hello" }),
              slackText("U0STRANGER", "hello", { channel: "D0STRANGER" }),
              slackText(SLACK_OWNER, "bind"),
            ]);
            const picker = yield* Queue.take(slack.posts);
            expect(picker).toMatchObject({
              method: "chat.postMessage",
              params: { channel: SLACK_DM },
            });
            const [bind] = buttonValues(picker.params);
            expect(bind).toMatch(/^bind:[0-9a-f]{32}$/);

            // The right button pressed where others can read the answer is refused like a stranger.
            yield* Queue.offerAll(slack.frames, [slackPress(bind!, "C0PUBLIC"), slackPress(bind!)]);
            expect(yield* Queue.take(slack.posts)).toMatchObject({
              method: "chat.postEphemeral",
              params: { channel: SLACK_DM, user: SLACK_OWNER, text: "Bound." },
            });
            expect((yield* Queue.take(slack.posts)).method).toBe("chat.update");

            yield* seedApproval("request-s", "deploy prod");
            const prompt = yield* Queue.take(slack.posts);
            expect(prompt.params.channel).toBe(SLACK_DM);
            const [approve] = buttonValues(prompt.params);
            expect(approve).toMatch(/^ok:[0-9a-f]{32}$/);
            yield* Queue.offer(slack.frames, slackPress(approve!));
            expect(yield* Queue.take(fake.responses)).toEqual({
              requestId: "request-s",
              decision: "accept",
            });
            expect((yield* Queue.take(slack.posts)).params.text).toBe("Approved from Slack.");

            expect(slack.state.acks.map((ack) => JSON.parse(ack).envelope_id)).toHaveLength(5);
            expect(
              (yield* auditKinds).filter((kind) => kind === "messaging.inbound_refused"),
            ).toHaveLength(2);
          }),
        SLACK,
        slack.connectWith,
      );
    }),
);

it.effect("Slack reopens its socket after a disconnect envelope and closes it once disabled", () =>
  Effect.gen(function* () {
    const slack = yield* makeSlackFake();
    yield* run(
      () =>
        Effect.gen(function* () {
          const notifications = yield* Notifications.Notifications;
          const channelId = yield* connectSlack();
          yield* Queue.offer(slack.frames, slackText(SLACK_OWNER, "help"));
          expect((yield* Queue.take(slack.posts)).params.text).toContain("bind picks the thread");
          expect(slack.state).toMatchObject({ connects: 1, opens: 1, closes: 0 });

          yield* Queue.offerAll(slack.frames, [
            JSON.stringify({ type: "disconnect", reason: "refresh_requested" }),
            slackText(SLACK_OWNER, "help"),
          ]);
          yield* Queue.take(slack.posts);
          expect(slack.state).toMatchObject({ connects: 2, opens: 2, closes: 1 });

          yield* notifications.setChannelEnabled({ channelId, enabled: false });
          expect(slack.state.closes).toBe(2);
          yield* TestClock.adjust("1 hour");
          expect(slack.state.connects).toBe(2);
        }),
      SLACK,
      slack.connectWith,
    );
  }),
);

it.effect("Slack refuses an Enterprise Grid workspace before its socket opens", () =>
  Effect.gen(function* () {
    const slack = yield* makeSlackFake({ enterprise_id: "E0GRID" });
    yield* run(
      () =>
        Effect.gen(function* () {
          yield* connectSlack();
          yield* TestClock.adjust("1 hour");
          expect(slack.state).toMatchObject({ connects: 0, opens: 0 });
          expect(yield* auditKinds).toContain("messaging.listen_refused");
        }),
      SLACK,
      slack.connectWith,
    );
  }),
);

it.effect("an allow-listed Grid org connects, and an event from another org is refused", () =>
  Effect.gen(function* () {
    const slack = yield* makeSlackFake({ enterprise_id: "E0GRID" });
    yield* run(
      (fake) =>
        Effect.gen(function* () {
          yield* connectSlack(["E0GRID"]);
          yield* Queue.offerAll(slack.frames, [
            slackText(SLACK_OWNER, "help", { enterpriseId: "E0OTHER" }),
            slackText(SLACK_OWNER, "help", { enterpriseId: "E0GRID" }),
          ]);
          expect((yield* Queue.take(slack.posts)).params.text).toContain("bind picks the thread");
          expect(yield* Queue.size(slack.posts)).toBe(0);
          expect(yield* Queue.size(fake.turns)).toBe(0);
          const sql = yield* SqlClient.SqlClient;
          const refused = yield* sql<{ readonly detail_json: string }>`SELECT detail_json
              FROM audit_events WHERE kind = 'messaging.inbound_refused'`;
          expect(refused.map((row) => JSON.parse(row.detail_json).reason)).toEqual([
            "Enterprise Grid workspace not allowed",
          ]);
        }),
      SLACK,
      slack.connectWith,
    );
  }),
);

it.effect("a Slack thread is its own chat and hears only about the thread it is bound to", () =>
  Effect.gen(function* () {
    const slack = yield* makeSlackFake();
    yield* run(
      () =>
        Effect.gen(function* () {
          yield* seedThread;
          yield* connectSlack();
          // A top-level DM and a reply inside a Slack thread of that DM.
          yield* Queue.offerAll(slack.frames, [
            slackText(SLACK_OWNER, "help"),
            envelope("events_api", {
              event: {
                type: "message",
                user: SLACK_OWNER,
                channel: SLACK_DM,
                channel_type: "im",
                text: "help",
                ts: "2.2",
                thread_ts: "2.1",
              },
            }),
          ]);
          yield* Queue.take(slack.posts);
          expect((yield* Queue.take(slack.posts)).params).toMatchObject({
            channel: SLACK_DM,
            thread_ts: "2.1",
          });
          const chats = yield* (yield* MessagingService).listChats;
          expect(chats.map((chat) => chat.chatId).toSorted()).toEqual([
            SLACK_DM,
            `${SLACK_DM}:2.1`,
          ]);

          // The unbound Slack thread stays quiet; the top-level DM hears everything.
          yield* seedApproval("request-t", "ls");
          expect((yield* Queue.take(slack.posts)).params).toMatchObject({ channel: SLACK_DM });
          expect(yield* Queue.size(slack.posts)).toBe(0);
        }),
      SLACK,
      slack.connectWith,
    );
  }),
);

it.effect("Slack denies on silence even while no frame arrives", () =>
  Effect.gen(function* () {
    const slack = yield* makeSlackFake();
    yield* run(
      (fake) =>
        Effect.gen(function* () {
          yield* seedThread;
          yield* connectSlack();
          yield* Queue.offer(slack.frames, slackText(SLACK_OWNER, "bind"));
          const [bind] = buttonValues((yield* Queue.take(slack.posts)).params);
          yield* Queue.offer(slack.frames, slackPress(bind!));
          yield* Queue.take(slack.posts);
          yield* Queue.take(slack.posts);
          yield* seedApproval("request-q", "rm -rf build");
          yield* Queue.take(slack.posts);

          yield* TestClock.adjust("6 minutes");
          expect(yield* Queue.take(fake.responses)).toEqual({
            requestId: "request-q",
            decision: "decline",
          });
        }),
      SLACK,
      slack.connectWith,
    );
  }),
);
