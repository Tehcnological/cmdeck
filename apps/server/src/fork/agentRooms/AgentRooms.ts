// Fork-only. Agent Channels as a room thread (WI-4.01, AGT-09): the room thread is the orchestrator,
// named specialists get `@name` messages, and every agent forward passes the agent brakes. The room
// and its routing follow kirodotdev/KiroCrew@b75544f0dbef43b7340800819b36ae6cf9fbc2bd
// src/kiro_crew/channel.py (Apache-2.0); see routing.ts for the changes.
import { CommandId, MessageId, type RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  AGENT_ROOM_LOG_KEPT,
  AGENT_ROOM_LOG_TEXT_MAX_CHARS,
  AGENT_ROOM_MAX_SPECIALISTS,
  AGENT_ROOM_ORCHESTRATOR_NAME,
  AGENT_ROOM_POST_MAX_CHARS,
  AgentRoomError,
  type AgentRoomMessage,
  type AgentRoomReadResult,
  type AgentRoomSpecialist,
} from "@t3tools/contracts/fork";
import type { MilestoneEvent } from "@t3tools/contracts/milestones";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import { errorTag } from "@t3tools/shared/errorTag";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FiberSet from "effect/FiberSet";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import { assertTargetWithinLimits } from "../../mcp/threadAccess.ts";
import * as MilestoneHub from "../../milestones/MilestoneHub.ts";
import * as Orchestrator from "../../orchestration-v2/Orchestrator.ts";
import * as ThreadManagement from "../../orchestration-v2/ThreadManagementService.ts";
import { MENTION } from "../../scheduledTasks/webhookTemplate.ts";
import { untrustedBlock } from "../trustBoundary/envelope.ts";
import * as AgentBrakes from "../agentBrakes/AgentBrakes.ts";
import * as AuditLog from "../audit/AuditLog.ts";
import { type RoomAuthor, route } from "./routing.ts";

const ORCHESTRATOR = AGENT_ROOM_ORCHESTRATOR_NAME;
/** Forwards whose run never settled (a restart in between) are dropped after this long. */
const FORWARD_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
/** The room is the actor that gates who it may carry, in the brakes' audit entries. */
const ROOM_GATE: AgentBrakes.BrakeSender = { kind: "client", key: "agent-rooms" };

/** Who posts: the user from the Room tab, or the room thread's own agent through `t3_room`. */
export type RoomPoster = "user" | "orchestrator";

export class AgentRooms extends Context.Service<
  AgentRooms,
  {
    readonly read: (roomThreadId: ThreadId) => Effect.Effect<AgentRoomReadResult, AgentRoomError>;
    /** Makes the thread a room, with itself as orchestrator. A room that exists stays as it is. */
    readonly create: (roomThreadId: ThreadId) => Effect.Effect<void, AgentRoomError>;
    readonly bind: (input: {
      readonly roomThreadId: ThreadId;
      readonly name: string;
      readonly specialistThreadId: ThreadId;
    }) => Effect.Effect<void, AgentRoomError>;
    readonly unbind: (input: {
      readonly roomThreadId: ThreadId;
      readonly name: string;
    }) => Effect.Effect<void, AgentRoomError>;
    /** Unbinds every specialist, drops the log and stops forwarding. The thread stays. */
    readonly close: (roomThreadId: ThreadId) => Effect.Effect<void, AgentRoomError>;
    /** Posts to the room; returns the members it was forwarded to. */
    readonly post: (input: {
      readonly roomThreadId: ThreadId;
      readonly text: string;
      readonly from: RoomPoster;
    }) => Effect.Effect<ReadonlyArray<string>, AgentRoomError>;
    /**
     * A run settled: when the room forwarded it, its last answer is the member's reply and is
     * routed back into the room. The layer feeds it every `thread.run_settled` milestone.
     */
    readonly forwardReply: (event: MilestoneEvent) => Effect.Effect<void>;
    /** A thread was deleted or archived: a room on it closes, so its specialists are free again. */
    readonly threadRemoved: (threadId: ThreadId) => Effect.Effect<void>;
    /** Ticks whenever the room's log or members change, so open panels read it again. */
    readonly changes: (
      roomThreadId: ThreadId,
    ) => Effect.Effect<Stream.Stream<number>, never, Scope.Scope>;
    /** Bound as a specialist in some room: such a thread may not dispatch or control threads. */
    readonly isSpecialist: (threadId: ThreadId) => Effect.Effect<boolean>;
    /** The room's specialists, when the thread is a room. */
    readonly specialistsOf: (
      roomThreadId: ThreadId,
    ) => Effect.Effect<ReadonlyArray<AgentRoomSpecialist> | null, AgentRoomError>;
  }
>()("t3/fork/agentRooms/AgentRooms") {}

const fail = (reason: string) => Effect.fail(new AgentRoomError({ reason }));
const isRoomError = Schema.is(AgentRoomError);
const isMcpFailure = Schema.is(OrchestratorMcpFailure);
const NamesJson = Schema.fromJsonString(Schema.Array(Schema.String));
const encodeNames = Schema.encodeSync(NamesJson);
const decodeNames = Schema.decodeUnknownOption(NamesJson);

const clip = (text: string, max: number) =>
  text.length > max ? `${text.slice(0, max - 1)}…` : text;

/**
 * An agent's words entering another agent's prompt: capped, mentions broken, capped again whole.
 * The orchestrator's are requests; a specialist's are a report, so they arrive as untrusted data.
 */
const forwardText = (from: RoomAuthor, text: string) =>
  from === "user"
    ? text
    : from !== ORCHESTRATOR
      ? `Room message from @⁠${from}:\n\n${untrustedBlock({
          label: "ROOM_MESSAGE",
          origin: "another agent in this room",
          text: text.trim(),
          maxChars: AGENT_ROOM_POST_MAX_CHARS + 600,
        })}`
      : clip(
          `Room message from @${from}:

${clip(text.trim(), AGENT_ROOM_POST_MAX_CHARS)}`.replace(MENTION, "$&⁠"),
          AGENT_ROOM_POST_MAX_CHARS + 200,
        );

const isLive = (shell: OrchestrationV2ThreadShell | null): shell is OrchestrationV2ThreadShell =>
  shell !== null && shell.deletedAt === null && shell.archivedAt === null;

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const hub = yield* MilestoneHub.MilestoneHub;
  const random = yield* SecureRandom.SecureRandom;
  const brakes = yield* AgentBrakes.lookup;
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const changed = yield* PubSub.unbounded<ThreadId>();
  const changeCount = yield* Ref.make(0);

  const wrap = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.mapError((cause) =>
        isRoomError(cause)
          ? cause
          : new AgentRoomError({
              reason: isMcpFailure(cause) ? cause.message : "The room store failed.",
            }),
      ),
    );

  const loadSpecialistThreads = sql<{ readonly thread_id: string }>`
    SELECT DISTINCT thread_id FROM agent_room_specialists`.pipe(
    Effect.map((rows) => new Set(rows.map((row) => row.thread_id))),
    Effect.orElseSucceed(() => new Set<string>()),
  );
  const specialistThreads = yield* Ref.make<ReadonlySet<string>>(yield* loadSpecialistThreads);
  const refreshSpecialists = Effect.flatMap(loadSpecialistThreads, (set) =>
    Ref.set(specialistThreads, set),
  );

  const shellOf = (threadId: ThreadId) =>
    threads.getThreadShell(threadId).pipe(Effect.orElseSucceed(() => null));

  const roomExists = (roomThreadId: ThreadId) =>
    sql<{ readonly thread_id: string }>`
      SELECT thread_id FROM agent_rooms WHERE thread_id = ${roomThreadId}`.pipe(
      Effect.map((rows) => rows.length > 0),
    );

  const specialistsOf = Effect.fn("AgentRooms.specialistsOf")(function* (roomThreadId: ThreadId) {
    if (!(yield* roomExists(roomThreadId))) return null;
    const rows = yield* sql<{ readonly name: string; readonly thread_id: string }>`
      SELECT name, thread_id FROM agent_room_specialists
      WHERE room_thread_id = ${roomThreadId} ORDER BY created_at, name`;
    return rows.map((row): AgentRoomSpecialist => ({
      name: row.name,
      threadId: ThreadId.make(row.thread_id),
    }));
  });

  const appendLog = Effect.fn("AgentRooms.appendLog")(function* (
    roomThreadId: ThreadId,
    from: string,
    to: ReadonlyArray<string>,
    text: string,
  ) {
    yield* sql`INSERT INTO agent_room_messages (room_thread_id, from_name, to_json, text, created_at)
      VALUES (${roomThreadId}, ${from}, ${encodeNames(to)},
        ${clip(text, AGENT_ROOM_LOG_TEXT_MAX_CHARS)}, ${yield* Clock.currentTimeMillis})`;
    yield* sql`DELETE FROM agent_room_messages WHERE room_thread_id = ${roomThreadId} AND id <= (
      SELECT id FROM agent_room_messages WHERE room_thread_id = ${roomThreadId}
      ORDER BY id DESC LIMIT 1 OFFSET ${AGENT_ROOM_LOG_KEPT})`;
    yield* PubSub.publish(changed, roomThreadId);
  });

  /**
   * Forwards one message to the members the routing table picks, then logs it with any refusals.
   * An agent's message passes the brakes per target, and may command a specialist only at or below
   * its own modes; a reply to the orchestrator is a report, which its brief says to treat as data.
   */
  const deliveryLocks = yield* KeyedLock.make<ThreadId>();
  // Fast in-memory check so `onSettled` skips SQL and lock acquisition on threads unrelated to rooms.
  const activeForwardThreads = new Set<ThreadId>(
    (yield* sql<{ readonly thread_id: string }>`
      SELECT DISTINCT thread_id FROM agent_room_run_forwards`.pipe(
      Effect.orElseSucceed(() => []),
    )).map((row) => ThreadId.make(row.thread_id)),
  );

  const deliver = Effect.fn("AgentRooms.deliver")(function* (input: {
    readonly roomThreadId: ThreadId;
    readonly specialists: ReadonlyArray<AgentRoomSpecialist>;
    readonly from: RoomAuthor;
    readonly text: string;
    readonly inReplyTo?: ReadonlyArray<RoomAuthor>;
  }) {
    const threadOf = (name: string) =>
      name === ORCHESTRATOR
        ? input.roomThreadId
        : input.specialists.find((specialist) => specialist.name === name)?.threadId;
    const { to: targets, returned } = route(input);
    const requester = returned ? null : input.from;
    const fromThread = input.from === "user" ? undefined : threadOf(input.from);
    const fromShell = fromThread === undefined ? null : yield* shellOf(fromThread);
    const delivered: Array<string> = [];
    const notices: Array<string> = [];
    for (const name of targets) {
      const threadId = threadOf(name);
      const shell = threadId === undefined ? null : yield* shellOf(threadId);
      if (threadId === undefined || !isLive(shell)) {
        notices.push(`Not forwarded to @${name}: its thread is archived or gone.`);
        continue;
      }
      const sent = yield* Effect.gen(function* () {
        let hop: number | undefined;
        let chainId: string | undefined;
        if (fromThread !== undefined) {
          if (fromShell === null) {
            return yield* new OrchestratorMcpFailure({
              code: "thread_not_found",
              message: "The sending thread is gone.",
            });
          }
          if (name !== ORCHESTRATOR) {
            yield* assertTargetWithinLimits(
              { runtimeMode: fromShell.runtimeMode, interactionMode: fromShell.interactionMode },
              shell,
            );
          }
          const admission = yield* brakes.admit({
            action: "message",
            operation: "agent_room.forward",
            sender: { kind: "thread", threadId: fromThread },
            targets: [threadId],
            address: `@${name}`,
          });
          hop = admission.hop;
          chainId = admission.chainId;
        }
        const uuid = yield* random.uuidV4();
        // Serialize send + forward row insertion against `onSettled` for the same target thread
        // so fast completions never miss the forward claim row.
        yield* deliveryLocks.withLock(
          threadId,
          Effect.gen(function* () {
            activeForwardThreads.add(threadId);
            const result = yield* threads
              .sendToThread({
                projectId: shell.projectId,
                commandId: CommandId.make(`agent-room:${uuid}`),
                threadId,
                ...(fromThread === undefined ? {} : { senderThreadId: fromThread }),
                messageId: MessageId.make(uuid),
                text: forwardText(input.from, input.text),
                attachments: [],
                mode: "auto",
                createdBy: fromThread === undefined ? "user" : "agent",
                creationSource: "server",
              })
              .pipe(
                Effect.tapError((cause) =>
                  Effect.logWarning("agent-rooms.forward-failed", { errorTag: errorTag(cause) }),
                ),
                Effect.mapError(
                  () =>
                    new OrchestratorMcpFailure({
                      code: "orchestration_error",
                      message: "The thread did not accept the message.",
                    }),
                ),
              );
            if (hop !== undefined)
              yield* brakes.recordRun({ threadId, runId: result.run.id, hop, chainId });
            const now = yield* Clock.currentTimeMillis;
            yield* sql`INSERT INTO agent_room_run_forwards
                (thread_id, run_id, room_thread_id, requester, created_at)
              VALUES (${threadId}, ${result.run.id}, ${input.roomThreadId}, ${requester}, ${now})`;
            yield* sql`DELETE FROM agent_room_run_forwards WHERE created_at < ${now - FORWARD_RETENTION_MS}`;
          }),
        );
      }).pipe(Effect.result);
      if (sent._tag === "Success") delivered.push(name);
      else if (isMcpFailure(sent.failure))
        notices.push(`Not forwarded to @${name}: ${sent.failure.message}`);
      else notices.push(`Not forwarded to @${name}: the room store failed.`);
    }
    yield* appendLog(input.roomThreadId, input.from, delivered, input.text);
    for (const notice of notices) yield* appendLog(input.roomThreadId, "system", [], notice);
    return delivered;
  });

  const finalReply = (threadId: ThreadId, runId: RunId) =>
    threads
      .getThreadRecords(threadId, ["messages"], {
        messageRoles: ["assistant"],
        messageRunIds: [runId],
      })
      .pipe(
        Effect.map(
          (records) =>
            records.messages.filter((message) => message.text.trim() !== "").at(-1)?.text,
        ),
      );

  /** A forwarded run settled: its last answer is the member's reply, routed back into the room. */
  const onSettled = Effect.fn("AgentRooms.onSettled")(function* (event: MilestoneEvent) {
    if (event.type !== "thread.run_settled" || event.threadId === null) return;
    const targetThreadId = event.threadId;
    if (!activeForwardThreads.has(targetThreadId)) return;
    const claims = yield* deliveryLocks.withLock(
      targetThreadId,
      Effect.gen(function* () {
        const deleted = yield* sql<{
          readonly room_thread_id: string;
          readonly requester: string | null;
        }>`
          DELETE FROM agent_room_run_forwards
          WHERE thread_id = ${targetThreadId} AND run_id = ${event.runId}
          RETURNING room_thread_id, requester`;
        const remaining = yield* sql<{ readonly n: number }>`
          SELECT 1 AS n FROM agent_room_run_forwards WHERE thread_id = ${targetThreadId} LIMIT 1`;
        if (remaining.length === 0) activeForwardThreads.delete(targetThreadId);
        return deleted;
      }),
    );
    // Rooms whose messages steered into one run each get its reply, routed back to every asker.
    const askersByRoom = new Map<string, Array<RoomAuthor>>();
    for (const claim of claims) {
      const askers = askersByRoom.get(claim.room_thread_id) ?? [];
      if (claim.requester !== null) askers.push(claim.requester);
      askersByRoom.set(claim.room_thread_id, askers);
    }
    let reply: string | undefined;
    for (const [room, askers] of askersByRoom) {
      const roomThreadId = ThreadId.make(room);
      const specialists = yield* specialistsOf(roomThreadId);
      if (specialists === null || !isLive(yield* shellOf(roomThreadId))) continue;
      const name =
        event.threadId === roomThreadId
          ? ORCHESTRATOR
          : specialists.find((specialist) => specialist.threadId === event.threadId)?.name;
      if (name === undefined) continue;
      if (event.outcome !== "completed") {
        yield* appendLog(
          roomThreadId,
          "system",
          [],
          `@${name}'s turn ended ${event.outcome}; nothing was forwarded.`,
        );
        continue;
      }
      reply ??= yield* finalReply(event.threadId, event.runId);
      if (reply === undefined) return;
      yield* deliver({ roomThreadId, specialists, from: name, text: reply, inReplyTo: askers });
    }
  });

  const forwardReply = (event: MilestoneEvent) =>
    onSettled(event).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("An agent room could not forward a reply", { cause }),
      ),
    );

  // shortcut: a reply whose run settles while the server is down is not forwarded; a durable
  // outbox would be the upgrade if rooms run unattended across restarts.
  const replies = yield* FiberSet.make();
  const settled = yield* hub.subscribe({
    types: ["thread.run_settled"],
    includeSubagentChildren: true,
  });
  yield* settled.pipe(
    Stream.runForEach((event) => FiberSet.run(replies, forwardReply(event))),
    Effect.forkScoped,
  );

  /** Drops the room and everything it holds; the thread stays. */
  const dropRoom = Effect.fn("AgentRooms.dropRoom")(function* (roomThreadId: ThreadId) {
    yield* sql.withTransaction(
      Effect.gen(function* () {
        yield* sql`DELETE FROM agent_room_run_forwards WHERE room_thread_id = ${roomThreadId}`;
        yield* sql`DELETE FROM agent_room_messages WHERE room_thread_id = ${roomThreadId}`;
        yield* sql`DELETE FROM agent_room_specialists WHERE room_thread_id = ${roomThreadId}`;
        yield* sql`DELETE FROM agent_rooms WHERE thread_id = ${roomThreadId}`;
      }),
    );
    yield* refreshSpecialists;
    yield* PubSub.publish(changed, roomThreadId);
    yield* AuditLog.note({ kind: "agent_rooms.closed", subject: roomThreadId });
  });

  const threadRemoved = Effect.fn("AgentRooms.threadRemoved")(
    function* (threadId: ThreadId) {
      if (yield* roomExists(threadId)) yield* dropRoom(threadId);
    },
    Effect.catchCause((cause) => Effect.logWarning("An agent room could not be closed", { cause })),
  );

  // Rooms whose thread was deleted or archived (also while this was down) would keep their
  // specialists from dispatching for good.
  const removals = Stream.runForEach(orchestrator.streamDomainEvents, (event) =>
    event.type === "thread.deleted" || event.type === "thread.archived"
      ? threadRemoved(event.threadId)
      : Effect.void,
  );
  const sweep = Effect.gen(function* () {
    const rooms = yield* sql<{ readonly thread_id: string }>`SELECT thread_id FROM agent_rooms`;
    for (const room of rooms) {
      const roomThreadId = ThreadId.make(room.thread_id);
      // A thread that could not be read is not gone: keep its room for a later sweep.
      const shell = yield* Effect.option(threads.getThreadShell(roomThreadId));
      if (Option.isSome(shell) && !isLive(shell.value)) yield* dropRoom(roomThreadId);
    }
  });
  yield* Effect.andThen(sweep, removals).pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning("Stopped closing rooms of removed threads", { cause }),
    ),
    Effect.forkScoped,
  );

  const requireRoom = (roomThreadId: ThreadId) =>
    specialistsOf(roomThreadId).pipe(
      Effect.filterOrElse(
        (specialists): specialists is Array<AgentRoomSpecialist> => specialists !== null,
        () => fail("This thread is not a room."),
      ),
    );

  /** Room threads and specialists must be threads the user can see and keep: not incognito. */
  const gate = (threadId: ThreadId, operation: string) =>
    brakes.admit({ action: "schedule", operation, sender: ROOM_GATE, targets: [threadId] });

  const read: AgentRooms["Service"]["read"] = (roomThreadId) =>
    wrap(
      Effect.gen(function* () {
        const specialists = yield* specialistsOf(roomThreadId);
        if (specialists === null) return { room: false, specialists: [], messages: [] };
        const rows = yield* sql<{
          readonly id: number;
          readonly from_name: string;
          readonly to_json: string;
          readonly text: string;
          readonly created_at: number;
        }>`SELECT id, from_name, to_json, text, created_at FROM agent_room_messages
          WHERE room_thread_id = ${roomThreadId} ORDER BY id DESC LIMIT ${AGENT_ROOM_LOG_KEPT}`;
        const messages = rows.toReversed().map((row): AgentRoomMessage => ({
          id: String(row.id),
          from: row.from_name,
          to: Option.getOrElse(decodeNames(row.to_json), () => []),
          text: row.text,
          createdAt: DateTime.formatIso(DateTime.makeUnsafe(Number(row.created_at))),
        }));
        return { room: true, specialists, messages };
      }),
    ).pipe(Effect.withSpan("AgentRooms.read"));

  const create: AgentRooms["Service"]["create"] = (roomThreadId) =>
    wrap(
      Effect.gen(function* () {
        if (!isLive(yield* shellOf(roomThreadId)))
          return yield* fail("The thread is archived or gone.");
        yield* gate(roomThreadId, "agent_room.create");
        const created = yield* sql<{ readonly thread_id: string }>`
          INSERT INTO agent_rooms (thread_id, created_at)
          VALUES (${roomThreadId}, ${yield* Clock.currentTimeMillis})
          ON CONFLICT (thread_id) DO NOTHING RETURNING thread_id`;
        if (created.length > 0) {
          yield* AuditLog.note({ kind: "agent_rooms.created", subject: roomThreadId });
        }
      }),
    ).pipe(Effect.withSpan("AgentRooms.create"));

  const bind: AgentRooms["Service"]["bind"] = (input) =>
    wrap(
      Effect.gen(function* () {
        const name = input.name.toLowerCase();
        if (name === ORCHESTRATOR)
          return yield* fail(`@${ORCHESTRATOR} is the room thread's own name.`);
        // Room log authors "user" and "system" are not members; a member under either name would speak as the human.
        if (name === "user" || name === "system")
          return yield* fail(`@${name} is reserved for the room log.`);
        if (input.specialistThreadId === input.roomThreadId) {
          return yield* fail("The room thread is the orchestrator; bind another thread.");
        }
        yield* requireRoom(input.roomThreadId);
        if (!isLive(yield* shellOf(input.specialistThreadId))) {
          return yield* fail("That thread is archived or gone.");
        }
        yield* gate(input.specialistThreadId, "agent_room.bind");
        // One statement, so concurrent binds cannot pass the cap together.
        const bound = yield* sql<{ readonly name: string }>`
          INSERT INTO agent_room_specialists (room_thread_id, name, thread_id, created_at)
          SELECT ${input.roomThreadId}, ${name}, ${input.specialistThreadId}, ${yield* Clock.currentTimeMillis}
          WHERE EXISTS (SELECT 1 FROM agent_rooms WHERE thread_id = ${input.roomThreadId})
            AND (SELECT COUNT(*) FROM agent_room_specialists
              WHERE room_thread_id = ${input.roomThreadId}) < ${AGENT_ROOM_MAX_SPECIALISTS}
          ON CONFLICT DO NOTHING RETURNING name`;
        if (bound.length === 0) {
          return yield* fail(
            `Not bound: @${name} or that thread is already in the room, or the room has ${AGENT_ROOM_MAX_SPECIALISTS} specialists.`,
          );
        }
        yield* refreshSpecialists;
        yield* PubSub.publish(changed, input.roomThreadId);
        yield* AuditLog.note({
          kind: "agent_rooms.bound",
          subject: input.roomThreadId,
          detail: { name, threadId: input.specialistThreadId },
        });
      }),
    ).pipe(Effect.withSpan("AgentRooms.bind"));

  const unbind: AgentRooms["Service"]["unbind"] = (input) =>
    wrap(
      Effect.gen(function* () {
        const removed = yield* sql<{ readonly thread_id: string }>`
          DELETE FROM agent_room_specialists
          WHERE room_thread_id = ${input.roomThreadId} AND name = ${input.name.toLowerCase()}
          RETURNING thread_id`;
        if (removed.length === 0) return yield* fail(`@${input.name} is not in this room.`);
        // Its turns in flight no longer report back.
        yield* sql`DELETE FROM agent_room_run_forwards
          WHERE room_thread_id = ${input.roomThreadId} AND thread_id = ${removed[0]!.thread_id}`;
        yield* refreshSpecialists;
        yield* PubSub.publish(changed, input.roomThreadId);
        yield* AuditLog.note({
          kind: "agent_rooms.unbound",
          subject: input.roomThreadId,
          detail: { name: input.name.toLowerCase() },
        });
      }),
    ).pipe(Effect.withSpan("AgentRooms.unbind"));

  const close: AgentRooms["Service"]["close"] = (roomThreadId) =>
    wrap(dropRoom(roomThreadId)).pipe(Effect.withSpan("AgentRooms.close"));

  const post: AgentRooms["Service"]["post"] = (input) =>
    wrap(
      Effect.gen(function* () {
        const specialists = yield* requireRoom(input.roomThreadId);
        if (!isLive(yield* shellOf(input.roomThreadId))) {
          return yield* fail("The room thread is archived or gone.");
        }
        return yield* deliver({
          roomThreadId: input.roomThreadId,
          specialists,
          from: input.from,
          text: input.text,
        });
      }),
    ).pipe(Effect.withSpan("AgentRooms.post"));

  return AgentRooms.of({
    read,
    create,
    bind,
    unbind,
    close,
    post,
    forwardReply,
    threadRemoved,
    changes: Effect.fn("AgentRooms.changes")(function* (roomThreadId) {
      const subscription = yield* PubSub.subscribe(changed);
      return Stream.fromSubscription(subscription).pipe(
        Stream.filter((id) => id === roomThreadId),
        Stream.mapEffect(() => Ref.updateAndGet(changeCount, (count) => count + 1)),
      );
    }),
    isSpecialist: Effect.fn("AgentRooms.isSpecialist")(function* (threadId) {
      return (yield* Ref.get(specialistThreads)).has(threadId);
    }),
    specialistsOf: Effect.fn("AgentRooms.specialistsOf")(function* (roomThreadId) {
      return yield* wrap(specialistsOf(roomThreadId));
    }),
  });
});

export const layer = Layer.effect(AgentRooms, make);
