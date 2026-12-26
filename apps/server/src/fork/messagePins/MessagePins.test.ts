import { describe, expect, it } from "@effect/vitest";
import { MessageId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  MESSAGE_PIN_PREVIEW_LENGTH,
  MESSAGE_PINS_PER_THREAD,
  MessagePinsError,
} from "@t3tools/contracts/fork";
import type {
  OrchestrationV2AppThread,
  OrchestrationV2ConversationMessage,
} from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as Statement from "effect/sql/Statement";
import * as TestClock from "effect/testing/TestClock";

import * as ProjectionStore from "../../orchestration-v2/ProjectionStore.ts";
import * as Sqlite from "../../persistence/Sqlite.ts";
import * as MessagePins from "./MessagePins.ts";

// Built from parts so no literal token sits in the source.
const fakeToken = ["gh", "p_", "a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8"].join("");
const fakePem = [
  "-----BEGIN PRIVATE KEY-----",
  "MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC7".repeat(8),
  "-----END PRIVATE KEY-----",
].join("\n");

const thread = ThreadId.make("thread-pins");
const otherThread = ThreadId.make("thread-other");
const message = (n: number) => MessageId.make(`message-${n}`);

/** Messages the projection holds, by thread then id; a test adds the ones it pins. */
const stored = new Map<string, Map<string, OrchestrationV2ConversationMessage>>();
const store = (
  threadId: ThreadId,
  messageId: MessageId,
  text: string,
  role: "user" | "assistant" | "system" = "user",
  streaming = false,
  runId: RunId | null = null,
) => {
  const messages = stored.get(threadId) ?? new Map();
  messages.set(messageId, {
    id: messageId,
    threadId,
    runId,
    role,
    text,
    streaming,
  } as OrchestrationV2ConversationMessage);
  stored.set(threadId, messages);
};

/** Threads that are not plain live ones; any other id reads as a live thread. */
const threads = new Map<
  string,
  {
    readonly deleted?: true;
    readonly sideChat?: true;
    readonly fork?: { readonly source: ThreadId; readonly inheritedRuns: ReadonlyArray<RunId> };
  }
>();

const projection = Layer.mock(ProjectionStore.ProjectionStoreV2)({
  getMessagesById: (threadId, ids) =>
    Effect.succeed(
      new Map(
        ids.flatMap((id) => {
          const found = stored.get(threadId)?.get(id);
          return found === undefined ? [] : [[id, found] as const];
        }),
      ),
    ),
  findThread: (threadId) => {
    const shape = threads.get(threadId);
    return Effect.succeed({
      id: threadId,
      deletedAt: shape?.deleted ? DateTime.makeUnsafe(0) : null,
      lineage: shape?.sideChat ? { sideChat: true } : {},
      forkedFrom:
        shape?.fork === undefined
          ? null
          : { type: "run", threadId: shape.fork.source, runId: shape.fork.inheritedRuns.at(-1) },
    } as unknown as OrchestrationV2AppThread);
  },
  getForkSourceRunIds: (threadId) =>
    Effect.succeed(threads.get(threadId)?.fork?.inheritedRuns ?? []),
});

const layer = MessagePins.layer.pipe(
  Layer.provideMerge(Sqlite.layerMemory),
  Layer.provide(projection),
);

describe("MessagePins", () => {
  it.layer(layer)((it) => {
    it.effect("pins, lists oldest first per thread, and unpins", () =>
      Effect.gen(function* () {
        const pins = yield* MessagePins.MessagePins;
        store(thread, message(1), "a", "user");
        store(thread, message(2), "b", "assistant");
        store(otherThread, message(3), "c", "user");
        yield* pins.pin({ threadId: thread, messageId: message(1) });
        yield* TestClock.adjust("1 second");
        yield* pins.pin({ threadId: thread, messageId: message(2) });
        yield* pins.pin({ threadId: otherThread, messageId: message(3) });

        expect((yield* pins.list(thread)).map((pin) => [pin.messageId, pin.role])).toEqual([
          [message(1), "user"],
          [message(2), "assistant"],
        ]);

        yield* pins.unpin({ threadId: thread, messageId: message(1) });
        // Unpinning again is not an error: two clients may unpin the same message.
        yield* pins.unpin({ threadId: thread, messageId: message(1) });
        expect((yield* pins.list(thread)).map((pin) => pin.messageId)).toEqual([message(2)]);
        expect((yield* pins.list(otherThread)).map((pin) => pin.messageId)).toEqual([message(3)]);
      }),
    );

    it.effect("pinning a pinned message keeps the first pin", () =>
      Effect.gen(function* () {
        const pins = yield* MessagePins.MessagePins;
        const threadId = ThreadId.make("thread-idempotent");
        store(threadId, message(1), "first");
        const first = yield* pins.pin({ threadId, messageId: message(1) });
        yield* TestClock.adjust("1 minute");
        store(threadId, message(1), "edited since");
        expect(yield* pins.pin({ threadId, messageId: message(1) })).toEqual(first);
        expect(yield* pins.list(threadId)).toHaveLength(1);
      }),
    );

    it.effect("refuses a message the thread does not hold, a streaming one, or a system one", () =>
      Effect.gen(function* () {
        const pins = yield* MessagePins.MessagePins;
        const threadId = ThreadId.make("thread-refused");
        store(threadId, message(2), "still writing", "assistant", true);
        store(threadId, message(3), "compacted", "system");
        // Another thread's message is not this thread's to pin.
        store(otherThread, message(4), "elsewhere");
        for (const messageId of [message(1), message(2), message(3), message(4)]) {
          const refused = yield* pins.pin({ threadId, messageId }).pipe(Effect.flip);
          expect(refused.reason).toBe("not-found");
        }
        expect(yield* pins.list(threadId)).toEqual([]);
      }),
    );

    it.effect("stores a preview made from the whole message, redacted before it is cut", () =>
      Effect.gen(function* () {
        const pins = yield* MessagePins.MessagePins;
        const threadId = ThreadId.make("thread-redact");
        // A token straddling the preview's end: cutting first would keep an unrecognized prefix.
        const straddling = `${"x".repeat(MESSAGE_PIN_PREVIEW_LENGTH - 10)} ${fakeToken} tail`;
        // Leading space and a long key collapse when redacted, pulling a later token forward.
        const shifted = `   \n${fakePem}\n${"y".repeat(MESSAGE_PIN_PREVIEW_LENGTH)} ${fakeToken}`;
        // Past a client's old 2,000-character cut, the token must still be matched whole.
        const far = `${"z".repeat(1_995)} ${fakeToken}`;
        store(threadId, message(1), straddling);
        store(threadId, message(2), shifted);
        store(threadId, message(3), far);

        for (const messageId of [message(1), message(2), message(3)]) {
          const pinned = yield* pins.pin({ threadId, messageId });
          expect(pinned.preview).not.toContain(fakeToken.slice(0, 8));
          expect(pinned.preview).not.toContain("BEGIN PRIVATE KEY");
          expect(pinned.preview.length).toBeLessThanOrEqual(MESSAGE_PIN_PREVIEW_LENGTH);
          expect(pinned.preview).toBe(pinned.preview.trim());
        }
        expect(MessagePins.pinPreview(shifted).startsWith(" ")).toBe(false);
        expect((yield* pins.list(threadId)).map((pin) => pin.preview)).toEqual(
          [straddling, shifted, far].map(MessagePins.pinPreview),
        );
      }),
    );

    it.effect("refuses a pin past the per-thread cap", () =>
      Effect.gen(function* () {
        const pins = yield* MessagePins.MessagePins;
        const threadId = ThreadId.make("thread-full");
        for (let n = 0; n <= MESSAGE_PINS_PER_THREAD; n += 1) store(threadId, message(n), `${n}`);
        yield* Effect.forEach(
          Array.from({ length: MESSAGE_PINS_PER_THREAD }, (_, n) => n),
          (n) => pins.pin({ threadId, messageId: message(n) }),
        );
        const refused = yield* pins
          .pin({ threadId, messageId: message(MESSAGE_PINS_PER_THREAD) })
          .pipe(Effect.flip);
        expect(refused).toBeInstanceOf(MessagePinsError);
        expect(refused.reason).toBe("limit");
        // An existing pin still answers at the cap.
        const existing = yield* pins.pin({ threadId, messageId: message(0) });
        expect(existing.messageId).toBe(message(0));
      }),
    );

    it.effect("refuses a message of a deleted thread", () =>
      Effect.gen(function* () {
        const pins = yield* MessagePins.MessagePins;
        const threadId = ThreadId.make("thread-deleted");
        threads.set(threadId, { deleted: true });
        store(threadId, message(1), "gone with its thread");
        const refused = yield* pins.pin({ threadId, messageId: message(1) }).pipe(Effect.flip);
        expect(refused.reason).toBe("not-found");
      }),
    );

    it.effect("pins a message a run fork inherits, up to the fork point, under the fork", () =>
      Effect.gen(function* () {
        const pins = yield* MessagePins.MessagePins;
        const root = ThreadId.make("thread-root");
        const source = ThreadId.make("thread-source");
        const fork = ThreadId.make("thread-fork");
        const side = ThreadId.make("thread-side");
        const [early, late, sourceRun, afterFork] = ["r1", "r2", "r3", "r4"].map((id) =>
          RunId.make(id),
        );
        store(root, message(1), "from the root", "user", false, early);
        store(root, message(2), "root, after the source forked", "user", false, late);
        store(source, message(3), "from the source", "assistant", false, sourceRun);
        store(source, message(4), "source, after the fork", "user", false, afterFork);
        threads.set(source, { fork: { source: root, inheritedRuns: [early!] } });
        threads.set(fork, { fork: { source, inheritedRuns: [sourceRun!] } });
        threads.set(side, { sideChat: true, fork: { source, inheritedRuns: [sourceRun!] } });

        for (const messageId of [message(1), message(3)]) {
          const pinned = yield* pins.pin({ threadId: fork, messageId });
          expect(pinned.threadId).toBe(fork);
        }
        expect((yield* pins.list(fork)).map((pin) => pin.messageId)).toEqual([
          message(1),
          message(3),
        ]);
        expect(yield* pins.list(source)).toEqual([]);
        // Past either fork point, or into a side chat, the message is not in the timeline.
        for (const [threadId, messageId] of [
          [fork, message(2)],
          [fork, message(4)],
          [side, message(3)],
        ] as const) {
          const refused = yield* pins.pin({ threadId, messageId }).pipe(Effect.flip);
          expect(refused.reason).toBe("not-found");
        }
      }),
    );

    it.effect("answers a pin even when an unpin lands between its insert and read-back", () =>
      Effect.gen(function* () {
        const pins = yield* MessagePins.MessagePins;
        const threadId = ThreadId.make("thread-race");
        store(threadId, message(1), "raced");
        const go = yield* Deferred.make<void>();
        const done = yield* Deferred.make<void>();
        // Started outside the pin, so it is another client and not part of its transaction.
        const other = yield* Deferred.await(go).pipe(
          Effect.andThen(pins.unpin({ threadId, messageId: message(1) })),
          Effect.andThen(Deferred.succeed(done, undefined)),
          Effect.forkChild,
        );
        let raced = false;
        const unpinBeforeReadBack: Statement.Transformer = (statement) => {
          const [text] = statement.compile();
          if (raced || !/^SELECT[\s\S]*AND message_id/.test(text)) return Effect.succeed(statement);
          raced = true;
          // Inside the pin's transaction the unpin waits for its commit, so this only gives it a turn.
          return Deferred.succeed(go, undefined).pipe(
            Effect.andThen(
              TestClock.withLive(Deferred.await(done).pipe(Effect.timeoutOption("50 millis"))),
            ),
            Effect.as(statement),
          );
        };
        const pinned = yield* pins
          .pin({ threadId, messageId: message(1) })
          .pipe(Effect.provideService(Statement.CurrentTransformer, unpinBeforeReadBack));
        expect(pinned.messageId).toBe(message(1));
        yield* Fiber.join(other);
      }),
    );
  });
});

it.effect("drops the pins of deleted threads when it starts", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const thread = (threadId: string, deletedAt: string | null) =>
      sql`INSERT INTO orchestration_v2_projection_threads (thread_id, project_id, title,
          default_provider, provider_instance_id, runtime_mode, interaction_mode,
          active_provider_thread_id, created_at, updated_at, archived_at, deleted_at, payload_json)
        VALUES (${threadId}, 'project', 'title', 'codex', 'codex', 'full-access', 'default', NULL,
          '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', NULL, ${deletedAt}, '{}')`;
    yield* thread("thread-kept", null);
    yield* thread("thread-gone", "2026-01-02T00:00:00.000Z");
    for (const threadId of ["thread-kept", "thread-gone"]) {
      yield* sql`INSERT INTO message_pins (thread_id, message_id, role, preview, pinned_at)
        VALUES (${threadId}, 'message-1', 'user', 'text', 0)`;
    }
    yield* Effect.provide(Effect.void, MessagePins.layer.pipe(Layer.provide(projection)));
    expect(yield* sql`SELECT thread_id AS "threadId" FROM message_pins`).toEqual([
      { threadId: "thread-kept" },
    ]);
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);
