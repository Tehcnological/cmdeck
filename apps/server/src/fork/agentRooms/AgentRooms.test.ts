import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { describe, expect, it } from "@effect/vitest";
import { ProjectId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { MilestoneEvent } from "@t3tools/contracts/milestones";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as MilestoneHub from "../../milestones/MilestoneHub.ts";
import * as Orchestrator from "../../orchestration-v2/Orchestrator.ts";
import { OrchestratorProjectionError } from "../../orchestration-v2/Orchestrator.ts";
import * as ThreadManagement from "../../orchestration-v2/ThreadManagementService.ts";
import * as Sqlite from "../../persistence/Sqlite.ts";
import * as ServerSettings from "../../serverSettings.ts";
import * as AgentBrakes from "../agentBrakes/AgentBrakes.ts";
import * as AgentRooms from "./AgentRooms.ts";

const ROOM = ThreadId.make("room");
const CODER = ThreadId.make("coder");
const REVIEWER = ThreadId.make("reviewer");
const ROOM2 = ThreadId.make("room2");

interface FakeThread {
  runtimeMode: RuntimeMode;
  latestRunId: string | null;
  archived: boolean;
  /** A message while a run is live steers into it instead of starting another. */
  steers?: boolean;
}

interface Sent {
  readonly threadId: string;
  readonly text: string;
  readonly sender: string | undefined;
}

/** Threads whose every message starts a run; a run's answer is whatever `replies` holds for it. */
const makeWorld = () => {
  const threads: Record<string, FakeThread> = {
    [ROOM]: { runtimeMode: "approval-required", latestRunId: null, archived: false },
    [CODER]: { runtimeMode: "approval-required", latestRunId: null, archived: false },
    [REVIEWER]: { runtimeMode: "approval-required", latestRunId: null, archived: false },
    [ROOM2]: { runtimeMode: "approval-required", latestRunId: null, archived: false },
  };
  const sent: Array<Sent> = [];
  const replies: Record<string, string> = {};
  /** Threads whose shell read fails, as a busy or broken projection would. */
  const unreadable = new Set<string>();
  const shell = (id: string) => {
    const thread = threads[id];
    if (thread === undefined) return null;
    return {
      id: ThreadId.make(id),
      projectId: ProjectId.make("project"),
      runtimeMode: thread.runtimeMode,
      interactionMode: "default",
      archivedAt: thread.archived ? "2026-11-28T00:00:00.000Z" : null,
      deletedAt: null,
      activeRunId: null,
      latestRunId: thread.latestRunId,
      lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: id },
    } as unknown as OrchestrationV2ThreadShell;
  };
  const threadManagement = Layer.mock(ThreadManagement.ThreadManagementService)({
    getThreadShell: (threadId) =>
      unreadable.has(threadId)
        ? Effect.fail(new OrchestratorProjectionError({ threadId }))
        : Effect.succeed(shell(threadId)),
    sendToThread: (input) =>
      Effect.sync(() => {
        const thread = threads[input.threadId]!;
        const runId =
          thread.steers && thread.latestRunId !== null
            ? thread.latestRunId
            : `run-${sent.length + 1}`;
        thread.latestRunId = runId;
        sent.push({ threadId: input.threadId, text: input.text, sender: input.senderThreadId });
        return { run: { id: RunId.make(runId), status: "running" } } as never;
      }),
    getThreadRecords: (_threadId, _fields, filter) =>
      Effect.succeed({
        messages: (filter?.messageRunIds ?? []).flatMap((runId) =>
          replies[runId] === undefined ? [] : [{ text: replies[runId] }],
        ),
      } as never),
  });
  return { threads, sent, replies, unreadable, threadManagement };
};

type World = ReturnType<typeof makeWorld>;

/**
 * The room over the real brakes (hop limit 2, no cooldown); `swept` completes once the startup
 * sweep is done, since removals are followed only after it.
 */
const roomsLayer = (world: World, swept?: Deferred.Deferred<void>) =>
  AgentRooms.layer.pipe(
    Layer.provide(AgentBrakes.layer),
    Layer.provide(
      ServerSettings.layerTest({ cmdeck: { agentBrakes: { maxHops: 2, wakeCooldownSeconds: 0 } } }),
    ),
    Layer.provide(world.threadManagement),
    Layer.provide(
      Layer.mock(MilestoneHub.MilestoneHub)({ subscribe: () => Effect.succeed(Stream.never) }),
    ),
    Layer.provide(
      Layer.mock(Orchestrator.OrchestratorV2)({
        streamDomainEvents:
          swept === undefined
            ? Stream.never
            : Stream.unwrap(Effect.as(Deferred.succeed(swept, undefined), Stream.never)),
      }),
    ),
  );

/** The room over a fresh database. */
const layerFor = (world: World) =>
  roomsLayer(world).pipe(
    Layer.provideMerge(Sqlite.layerMemory),
    Layer.provideMerge(NodeCrypto.layer),
  );

/** The latest run of `threadId` finished, answering `reply`. */
const settle = (world: World, threadId: ThreadId, reply: string, outcome = "completed") =>
  Effect.gen(function* () {
    const runId = world.threads[threadId]!.latestRunId!;
    world.replies[runId] = reply;
    const rooms = yield* AgentRooms.AgentRooms;
    yield* rooms.forwardReply({
      id: `settled:${runId}`,
      occurredAt: "2026-11-28T00:00:00.000Z",
      projectId: ProjectId.make("project"),
      threadId,
      parentThreadId: null,
      actor: { type: "agent" },
      isSubagentChild: false,
      type: "thread.run_settled",
      runId: RunId.make(runId),
      outcome,
    } as MilestoneEvent);
  });

const setUp = Effect.gen(function* () {
  const rooms = yield* AgentRooms.AgentRooms;
  yield* rooms.create(ROOM);
  yield* rooms.bind({ roomThreadId: ROOM, name: "coder", specialistThreadId: CODER });
  yield* rooms.bind({ roomThreadId: ROOM, name: "reviewer", specialistThreadId: REVIEWER });
  return rooms;
});

const runWith = <A, E>(world: World, effect: Effect.Effect<A, E, AgentRooms.AgentRooms>) =>
  effect.pipe(Effect.provide(layerFor(world)));

describe("AgentRooms", () => {
  it.effect("routes posts and replies, and logs what the user sees", () => {
    const world = makeWorld();
    return runWith(
      world,
      Effect.gen(function* () {
        const rooms = yield* setUp;
        expect(yield* rooms.post({ roomThreadId: ROOM, text: "Plan it", from: "user" })).toEqual([
          "orchestrator",
        ]);
        // The orchestrator hands work to a specialist in its reply.
        yield* settle(world, ROOM, "@coder implement the plan");
        // The specialist's reply goes back to the orchestrator that asked, as a room message.
        yield* settle(world, CODER, "Implemented in abc123.");
        // The orchestrator's answer goes to nobody: it was answering the specialist, not naming one.
        yield* settle(world, ROOM, "All done.");

        expect(world.sent.map((sent) => [sent.threadId, sent.sender])).toEqual([
          [ROOM, undefined],
          [CODER, ROOM],
          [ROOM, CODER],
        ]);
        expect(world.sent[2]!.text).toContain(
          `Room message from @${String.fromCodePoint(0x2060)}coder`,
        );
        // A specialist's report is data to the orchestrator; the orchestrator's request is not.
        expect(world.sent[2]!.text).toMatch(
          /<<<BEGIN_UNTRUSTED_ROOM_MESSAGE_([0-9a-f]{32})>>>\nImplemented in abc123\.\n<<<END_UNTRUSTED_ROOM_MESSAGE_\1>>>$/u,
        );
        expect(world.sent[1]!.text).not.toContain("UNTRUSTED");
        const log = yield* rooms.read(ROOM);
        expect(log.messages.map((message) => [message.from, message.to])).toEqual([
          ["user", ["orchestrator"]],
          ["orchestrator", ["coder"]],
          ["coder", ["orchestrator"]],
          ["orchestrator", []],
        ]);
      }),
    );
  });

  it.effect(
    "stops a forwarding ping-pong loop via cycle detection while allowing multi-specialist corroboration",
    () => {
      const world = makeWorld();
      return runWith(
        world,
        Effect.gen(function* () {
          const rooms = yield* setUp;
          yield* rooms.post({ roomThreadId: ROOM, text: "@coder start", from: "user" });
          // Two round trips between coder and reviewer pass; the 3rd repeat on coder -> reviewer is stopped.
          yield* settle(world, CODER, "@reviewer check this");
          yield* settle(world, REVIEWER, "@coder fix it");
          yield* settle(world, CODER, "@reviewer fixed, re-check");
          yield* settle(world, REVIEWER, "@coder still broken");
          yield* settle(world, CODER, "@reviewer again");

          expect(world.sent.map((sent) => sent.threadId)).toEqual([
            CODER,
            REVIEWER,
            CODER,
            REVIEWER,
            CODER,
          ]);
          const log = yield* rooms.read(ROOM);
          const last = log.messages.at(-1)!;
          expect(last.from).toBe("system");
          expect(last.text).toContain("Not forwarded to @reviewer");
          expect(last.text).toContain("reply loop");
          expect(log.messages.at(-2)).toMatchObject({ from: "coder", to: [] });
        }),
      );
    },
  );

  it.effect("lets an agent command only specialists within its own modes", () => {
    const world = makeWorld();
    world.threads[CODER]!.runtimeMode = "full-access";
    return runWith(
      world,
      Effect.gen(function* () {
        const rooms = yield* setUp;
        expect(
          yield* rooms.post({ roomThreadId: ROOM, text: "@coder delete it", from: "orchestrator" }),
        ).toEqual([]);
        expect(world.sent).toEqual([]);
        // The user acts directly, so their own post is not capped.
        expect(yield* rooms.post({ roomThreadId: ROOM, text: "@coder go", from: "user" })).toEqual([
          "coder",
        ]);
      }),
    );
  });

  it.effect("stops forwarding once a specialist is unbound or the room is closed", () => {
    const world = makeWorld();
    return runWith(
      world,
      Effect.gen(function* () {
        const rooms = yield* setUp;
        yield* rooms.post({
          roomThreadId: ROOM,
          text: "@coder @reviewer go",
          from: "orchestrator",
        });
        expect(yield* rooms.isSpecialist(CODER)).toBe(true);
        yield* rooms.unbind({ roomThreadId: ROOM, name: "coder" });
        expect(yield* rooms.isSpecialist(CODER)).toBe(false);
        yield* settle(world, CODER, "@reviewer late reply");
        yield* rooms.close(ROOM);
        yield* settle(world, REVIEWER, "@orchestrator late reply");

        expect(world.sent.map((sent) => sent.threadId)).toEqual([CODER, REVIEWER]);
        expect(yield* rooms.read(ROOM)).toEqual({ room: false, specialists: [], messages: [] });
        expect(yield* rooms.isSpecialist(REVIEWER)).toBe(false);
      }),
    );
  });

  it.effect("sends a shared run's reply to every room that asked", () => {
    const world = makeWorld();
    world.threads[CODER]!.steers = true;
    return runWith(
      world,
      Effect.gen(function* () {
        const rooms = yield* setUp;
        yield* rooms.create(ROOM2);
        yield* rooms.bind({ roomThreadId: ROOM2, name: "coder", specialistThreadId: CODER });
        yield* rooms.post({ roomThreadId: ROOM, text: "@coder fix A", from: "orchestrator" });
        yield* rooms.post({ roomThreadId: ROOM2, text: "@coder fix B", from: "orchestrator" });
        yield* settle(world, CODER, "Fixed both.");

        expect(world.sent.map((sent) => [sent.threadId, sent.sender])).toEqual([
          [CODER, ROOM],
          [CODER, ROOM2],
          [ROOM, CODER],
          [ROOM2, CODER],
        ]);
        for (const room of [ROOM, ROOM2]) {
          expect((yield* rooms.read(room)).messages.at(-1)).toMatchObject({
            from: "coder",
            to: ["orchestrator"],
          });
        }
      }),
    );
  });

  it.effect("closes the room when its thread is deleted, freeing its specialists", () => {
    const world = makeWorld();
    return runWith(
      world,
      Effect.gen(function* () {
        const rooms = yield* setUp;
        expect(yield* rooms.isSpecialist(CODER)).toBe(true);
        yield* rooms.threadRemoved(CODER);
        expect(yield* rooms.isSpecialist(CODER)).toBe(true);
        yield* rooms.threadRemoved(ROOM);
        expect(yield* rooms.isSpecialist(CODER)).toBe(false);
        expect((yield* rooms.read(ROOM)).room).toBe(false);
      }),
    );
  });

  it.effect("the startup sweep closes rooms of removed threads, not of unreadable ones", () => {
    const world = makeWorld();
    return Effect.gen(function* () {
      yield* Effect.gen(function* () {
        const rooms = yield* setUp;
        yield* rooms.create(ROOM2);
      }).pipe(Effect.provide(roomsLayer(world)));
      // While the server was down ROOM2's thread was archived; at the restart ROOM's read fails.
      world.threads[ROOM2]!.archived = true;
      world.unreadable.add(ROOM);
      const swept = yield* Deferred.make<void>();
      yield* Effect.gen(function* () {
        const rooms = yield* AgentRooms.AgentRooms;
        yield* Deferred.await(swept);
        expect((yield* rooms.read(ROOM2)).room).toBe(false);
        expect((yield* rooms.read(ROOM)).specialists.map((s) => s.name)).toEqual([
          "coder",
          "reviewer",
        ]);
        expect(yield* rooms.isSpecialist(CODER)).toBe(true);
      }).pipe(Effect.provide(roomsLayer(world, swept)));
    }).pipe(Effect.provide(Layer.merge(Sqlite.layerMemory, NodeCrypto.layer)));
  });

  it.effect("ticks the room's change stream after its log is written", () => {
    const world = makeWorld();
    return runWith(
      world,
      Effect.scoped(
        Effect.gen(function* () {
          const rooms = yield* setUp;
          const changes = yield* rooms.changes(ROOM);
          yield* rooms.post({ roomThreadId: ROOM, text: "@coder go", from: "user" });
          yield* settle(world, CODER, "Done.");
          // The user's post, then the reply forwarded after the turn settled.
          const ticks = yield* changes.pipe(Stream.take(2), Stream.runCollect);
          expect(ticks).toEqual([1, 2]);
        }),
      ),
    );
  });

  it.effect("refuses names and threads a room cannot hold", () => {
    const world = makeWorld();
    return runWith(
      world,
      Effect.gen(function* () {
        const rooms = yield* setUp;
        const refused = (input: { name: string; specialistThreadId: ThreadId }) =>
          rooms.bind({ roomThreadId: ROOM, ...input }).pipe(Effect.flip);
        expect(
          (yield* refused({ name: "orchestrator", specialistThreadId: CODER })).reason,
        ).toContain("room thread's own name");
        for (const name of ["user", "User", "system"]) {
          expect((yield* refused({ name, specialistThreadId: CODER })).reason).toContain(
            "reserved",
          );
        }
        expect((yield* refused({ name: "self", specialistThreadId: ROOM })).reason).toContain(
          "orchestrator",
        );
        expect((yield* refused({ name: "twin", specialistThreadId: CODER })).reason).toContain(
          "already in the room",
        );
        expect(
          (yield* refused({ name: "ghost", specialistThreadId: ThreadId.make("missing") })).reason,
        ).toContain("archived or gone");
      }),
    );
  });
});
