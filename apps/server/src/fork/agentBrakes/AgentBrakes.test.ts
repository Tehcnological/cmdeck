import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { describe, expect, it } from "@effect/vitest";
import { RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { AgentBrakesSettings, ThreadMemoryMode } from "@t3tools/contracts/fork";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";

import type { McpInvocationScope } from "../../mcp/McpInvocationContext.ts";
import * as ThreadManagement from "../../orchestration-v2/ThreadManagementService.ts";
import * as Sqlite from "../../persistence/Sqlite.ts";
import * as ServerSettings from "../../serverSettings.ts";
import * as AuditLog from "../audit/AuditLog.ts";
import * as MemoryStore from "../memory/MemoryStore.ts";
import * as AgentBrakes from "./AgentBrakes.ts";
import { AGENT_HOP_HEADER, hopHeader, withAgentHop } from "./headers.ts";

interface Thread {
  readonly activeRunId?: string | null;
  readonly latestRunId?: string | null;
  readonly sideChat?: boolean;
  readonly mode?: ThreadMemoryMode;
}

const shell = (id: string, thread: Thread) =>
  ({
    id: ThreadId.make(id),
    deletedAt: null,
    activeRunId: thread.activeRunId === undefined ? null : thread.activeRunId,
    latestRunId: thread.latestRunId === undefined ? null : thread.latestRunId,
    lineage: {
      parentThreadId: null,
      relationshipToParent: null,
      rootThreadId: ThreadId.make(id),
      ...(thread.sideChat === undefined ? {} : { sideChat: thread.sideChat }),
    },
  }) as unknown as OrchestrationV2ThreadShell;

const layer = (threads: Record<string, Thread>, settings: Partial<AgentBrakesSettings> = {}) =>
  AgentBrakes.layer.pipe(
    Layer.provideMerge(AuditLog.layerService),
    Layer.provide(ServerSettings.layerTest({ cmdeck: { agentBrakes: settings } })),
    Layer.provide(
      Layer.mock(ThreadManagement.ThreadManagementService)({
        getThreadShell: (threadId) =>
          Effect.succeed(
            threads[threadId] === undefined ? null : shell(threadId, threads[threadId]),
          ),
      }),
    ),
    Layer.provide(
      Layer.mock(MemoryStore.MemoryStore)({
        threadMode: (threadId) => Effect.succeed(threads[threadId]?.mode ?? "persistent"),
      }),
    ),
    Layer.provideMerge(Sqlite.layerMemory),
    Layer.provideMerge(NodeCrypto.layer),
  );

/** Two threads whose current run is whichever one the last reply started. */
const runs: Record<string, string> = {};
const pingPong: Record<string, Thread> = {
  get a() {
    return { activeRunId: runs.a ?? null };
  },
  get b() {
    return { activeRunId: runs.b ?? null };
  },
};

const thread = (id: string): AgentBrakes.BrakeSender => ({
  kind: "thread",
  threadId: ThreadId.make(id),
});

const send = (from: string, to: ReadonlyArray<string>) =>
  Effect.flatMap(AgentBrakes.AgentBrakes, (brakes) =>
    brakes.admit({
      action: "message",
      operation: "t3_thread_send",
      sender: thread(from),
      targets: to.map((id) => ThreadId.make(id)),
    }),
  );

const spawn = (sender: AgentBrakes.BrakeSender, replay = false) =>
  Effect.flatMap(AgentBrakes.AgentBrakes, (brakes) =>
    brakes.admit({ action: "spawn", operation: "delegate_task", sender, replay }),
  );

const failureOf = <A>(exit: Exit.Exit<A, { readonly code: string; readonly message: string }>) =>
  Exit.isFailure(exit) && exit.cause.reasons[0]?._tag === "Fail"
    ? exit.cause.reasons[0].error
    : undefined;

const refusals = Effect.flatMap(AuditLog.AuditLog, (audit) => audit.list({})).pipe(
  Effect.map(({ entries }) =>
    entries.filter((entry) => entry.kind === "agent_brakes.refused").map((entry) => entry.detail),
  ),
);

describe("AgentBrakes", () => {
  it.effect("counts hops along a chain and stops it at the limit", () =>
    Effect.gen(function* () {
      const brakes = yield* AgentBrakes.AgentBrakes;
      // A works for its user; B and C each run the turn the agent before them started.
      const first = yield* send("a", ["b"]);
      expect(first.hop).toBe(1);
      yield* brakes.recordRun({ threadId: ThreadId.make("b"), runId: RunId.make("rb"), hop: 1 });
      const second = yield* send("b", ["c"]);
      expect(second.hop).toBe(2);
      yield* brakes.recordRun({ threadId: ThreadId.make("c"), runId: RunId.make("rc"), hop: 2 });

      const refused = failureOf(yield* Effect.exit(send("c", ["d"])));
      expect(refused?.code).toBe("capability_denied");
      expect(refused?.message).toContain("hop 3");
      expect(yield* refusals).toEqual([
        { operation: "t3_thread_send", action: "message", reason: "hop_limit" },
      ]);
      // A thread back at work for its user starts a new chain.
      expect((yield* send("a", ["d"])).hop).toBe(1);
    }).pipe(
      Effect.provide(
        layer(
          {
            a: { activeRunId: "ra" },
            b: { activeRunId: "rb" },
            c: { activeRunId: "rc" },
            d: {},
          },
          { maxHops: 2 },
        ),
      ),
    ),
  );

  it.effect("stops two agents replying to each other at the hop limit", () =>
    Effect.gen(function* () {
      const brakes = yield* AgentBrakes.AgentBrakes;
      // Each reply wakes the other thread, whose new run carries the hop it was sent at.
      let run = 0;
      const reply = (from: string, to: string) =>
        send(from, [to]).pipe(
          Effect.tap(({ hop }) => {
            run += 1;
            runs[to] = `run-${run}`;
            return brakes.recordRun({
              threadId: ThreadId.make(to),
              runId: RunId.make(`run-${run}`),
              hop,
            });
          }),
        );
      const hops: Array<number> = [];
      for (const [from, to] of [
        ["a", "b"],
        ["b", "a"],
        ["a", "b"],
        ["b", "a"],
      ] as const) {
        hops.push((yield* reply(from, to)).hop);
      }
      expect(hops).toEqual([1, 2, 3, 4]);
      expect(failureOf(yield* Effect.exit(reply("a", "b")))?.message).toContain("hop 5");
    }).pipe(Effect.provide(layer(pingPong, { maxHops: 4, wakeCooldownSeconds: 0 }))),
  );

  it.effect("keeps a steered run at the higher hop it was given", () =>
    Effect.gen(function* () {
      const brakes = yield* AgentBrakes.AgentBrakes;
      const b = ThreadId.make("b");
      yield* brakes.recordRun({ threadId: b, runId: RunId.make("rb"), hop: 3 });
      yield* brakes.recordRun({ threadId: b, runId: RunId.make("rb"), hop: 1 });
      expect(yield* brakes.hopOf(thread("b"))).toBe(3);
    }).pipe(Effect.provide(layer({ b: { activeRunId: "rb" } }))),
  );

  it.effect("refuses a thread sending to itself", () =>
    Effect.gen(function* () {
      const refused = failureOf(yield* Effect.exit(send("a", ["a"])));
      expect(refused?.code).toBe("invalid_request");
      expect((yield* refusals)[0]?.reason).toBe("self_target");
    }).pipe(Effect.provide(layer({ a: { activeRunId: "ra" } }))),
  );

  it.effect("answers an incognito or side chat target exactly as a missing one", () =>
    Effect.gen(function* () {
      const missing = failureOf(yield* Effect.exit(send("a", ["gone"])));
      const incognito = failureOf(yield* Effect.exit(send("a", ["secret"])));
      const sideChat = failureOf(yield* Effect.exit(send("a", ["aside"])));
      expect(missing?.code).toBe("thread_not_found");
      expect(missing?.message).toBe("Thread gone was not found.");
      expect(incognito?.code).toBe("thread_not_found");
      expect(incognito?.message).toBe("Thread secret was not found.");
      expect(sideChat?.message).toBe("Thread aside was not found.");
      expect((yield* refusals).map((detail) => detail.reason)).toEqual([
        "not_visible",
        "not_visible",
      ]);
    }).pipe(
      Effect.provide(
        layer({
          a: { activeRunId: "ra" },
          secret: { mode: "incognito" },
          aside: { sideChat: true },
        }),
      ),
    ),
  );

  it.effect("keeps an incognito or temporary thread from sending to others", () =>
    Effect.gen(function* () {
      const refused = failureOf(yield* Effect.exit(send("quiet", ["b"])));
      expect(refused?.code).toBe("capability_denied");
      expect((yield* refusals)[0]?.reason).toBe("ephemeral_caller");
      // Its own delegated children inherit the mode, so starting one is allowed.
      expect((yield* spawn(thread("quiet"))).hop).toBe(1);
    }).pipe(Effect.provide(layer({ quiet: { activeRunId: "rq", mode: "temporary" }, b: {} }))),
  );

  it.effect("refuses an address that names more than one thread", () =>
    Effect.gen(function* () {
      const refused = failureOf(yield* Effect.exit(send("a", ["b", "c"])));
      expect(refused?.code).toBe("invalid_request");
      expect(refused?.message).toContain("matches 2 threads");
      expect((yield* refusals)[0]?.reason).toBe("ambiguous_target");
    }).pipe(Effect.provide(layer({ a: {}, b: {}, c: {} }))),
  );

  it.effect("waits out a short wake cooldown instead of refusing", () =>
    Effect.gen(function* () {
      yield* send("a", ["idle"]);
      const second = yield* send("a", ["idle"]).pipe(Effect.forkChild);
      yield* TestClock.adjust("29 seconds");
      expect(second.pollUnsafe()).toBeUndefined();
      yield* TestClock.adjust("1 second");
      expect((yield* Fiber.join(second)).hop).toBe(1);
      // A running target is steered or queued, which wakes nothing.
      yield* send("a", ["busy"]);
      yield* send("a", ["busy"]);
      // Another sender has its own cooldown.
      yield* send("b", ["idle"]);
    }).pipe(
      Effect.provide(
        layer(
          { a: {}, b: {}, idle: {}, busy: { activeRunId: "run" } },
          { wakeCooldownSeconds: 30 },
        ),
      ),
    ),
  );

  it.effect("refuses a wake inside a long cooldown with the wait", () =>
    Effect.gen(function* () {
      yield* send("a", ["idle"]);
      yield* TestClock.adjust("100 seconds");
      const refused = failureOf(yield* Effect.exit(send("a", ["idle"])));
      expect(refused?.code).toBe("capability_denied");
      expect(refused?.message).toContain("Try again in 200s");
      expect((yield* refusals)[0]?.reason).toBe("wake_cooldown");
      yield* TestClock.adjust("200 seconds");
      yield* send("a", ["idle"]);
    }).pipe(Effect.provide(layer({ a: {}, idle: {} }, { wakeCooldownSeconds: 300 }))),
  );

  it.effect("charges concurrent spawns atomically against the daily budget", () =>
    Effect.gen(function* () {
      const exits = yield* Effect.forEach(
        Array.from({ length: 6 }, () => spawn(thread("a"))),
        Effect.exit,
        { concurrency: "unbounded" },
      );
      expect(exits.filter(Exit.isSuccess)).toHaveLength(3);
      expect(failureOf(exits.find(Exit.isFailure)!)?.message).toContain("started 3 threads today");
      // A retry of an accepted spawn is never charged or refused.
      yield* spawn(thread("a"), true);
      yield* TestClock.adjust("1 day");
      yield* spawn(thread("a"));
    }).pipe(Effect.provide(layer({ a: {} }, { dailySpawnBudget: 3 }))),
  );

  it.effect("charges a forwarded launch once, however often it is retried", () =>
    Effect.gen(function* () {
      const scope = { thread: { threadId: ThreadId.make("a") } } as McpInvocationScope;
      const launch = (key: string) =>
        AgentBrakes.beforeForwarding(scope, "t3_thread_launch", "peer", key);
      // Concurrent retries of one request pass together and spend one slot.
      const retries = yield* Effect.forEach(
        Array.from({ length: 3 }, () => launch("first")),
        Effect.exit,
        { concurrency: "unbounded" },
      );
      expect(retries.every(Exit.isSuccess)).toBe(true);
      yield* launch("second");
      // The budget of 2 is spent, yet an accepted request's retry still reaches the other side.
      expect(failureOf(yield* Effect.exit(launch("third")))?.message).toContain("started 2");
      yield* launch("first");
      // A refused request was never charged, so it is charged once the budget frees.
      yield* TestClock.adjust("1 day");
      yield* launch("third");
      yield* launch("third");
      yield* launch("fourth");
      expect(failureOf(yield* Effect.exit(launch("fifth")))?.message).toContain("started 2");
    }).pipe(Effect.provide(layer({ a: {} }, { dailySpawnBudget: 2 }))),
  );

  it.effect("counts a linked environment's hop from its header", () =>
    Effect.gen(function* () {
      const linked = (hop: number): AgentBrakes.BrakeSender => ({
        kind: "linked",
        key: "linked:peer/thread-x",
        hop,
      });
      expect((yield* spawn(linked(3))).hop).toBe(4);
      expect(failureOf(yield* Effect.exit(spawn(linked(4))))?.message).toContain("hop 5");
    }).pipe(Effect.provide(layer({}, { maxHops: 4 }))),
  );

  it.effect("passes everything through when the brakes are not running", () =>
    Effect.gen(function* () {
      const admission = yield* AgentBrakes.admit({
        action: "message",
        operation: "t3_thread_send",
        sender: thread("a"),
        targets: [ThreadId.make("a")],
      });
      expect(admission.target).toBe("a");
    }),
  );
});

describe("T3-Agent-Hop", () => {
  const scope = (linked: boolean) =>
    ({
      client: { sessionId: "s", label: "peer", access: "full-access", linked },
    }) as unknown as McpInvocationScope;

  it("is read only from a linked environment", () => {
    expect(withAgentHop(scope(true), { [AGENT_HOP_HEADER]: "2" }).client?.agentHop).toBe(2);
    expect(withAgentHop(scope(false), { [AGENT_HOP_HEADER]: "2" }).client?.agentHop).toBe(
      undefined,
    );
    expect(withAgentHop(scope(true), { [AGENT_HOP_HEADER]: "-1" }).client?.agentHop).toBe(
      undefined,
    );
    expect(AgentBrakes.senderOf(withAgentHop(scope(true), { [AGENT_HOP_HEADER]: "2" }))).toEqual({
      kind: "linked",
      key: "link:s",
      hop: 2,
    });
  });

  it("is sent only past hop 0", () => {
    expect(hopHeader(0)).toEqual({});
    expect(hopHeader(3)).toEqual({ [AGENT_HOP_HEADER]: "3" });
  });
});
