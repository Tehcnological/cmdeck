import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { describe, expect, it } from "@effect/vitest";
import { NodeId, ProjectId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { AgentBrakesSettings, ThreadMemoryMode } from "@t3tools/contracts/fork";
import type {
  OrchestrationV2Subagent,
  OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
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
import {
  AGENT_CHAIN_HEADER,
  AGENT_HOP_HEADER,
  chainHeader,
  hopHeader,
  withAgentHop,
} from "./headers.ts";
import type { DelegationDedupInput } from "./logic.ts";

interface Thread {
  readonly projectId?: string;
  readonly activeRunId?: string | null;
  readonly latestRunId?: string | null;
  readonly sideChat?: boolean;
  readonly mode?: ThreadMemoryMode;
  readonly subagents?: ReadonlyArray<OrchestrationV2Subagent>;
}

const shell = (id: string, thread: Thread) =>
  ({
    id: ThreadId.make(id),
    projectId: ProjectId.make(thread.projectId ?? "project:default"),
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
        getThreadRecords: (threadId) =>
          Effect.succeed({
            subagents: threads[threadId]?.subagents ?? [],
          } as never),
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

/** Threads whose current run is whichever one the last send or spawn started. */
const makeDynamicThreads = (ids: ReadonlyArray<string>) => {
  const runs: Record<string, string | null> = {};
  const threads: Record<string, Thread> = {};
  for (const id of ids) {
    Object.defineProperty(threads, id, {
      enumerable: true,
      get: () => ({ activeRunId: runs[id] ?? null }),
    });
  }
  return { runs, threads };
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

const spawn = (sender: AgentBrakes.BrakeSender, replay = false, dedup?: DelegationDedupInput) =>
  Effect.flatMap(AgentBrakes.AgentBrakes, (brakes) =>
    brakes.admit({ action: "spawn", operation: "delegate_task", sender, replay, dedup }),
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

const fakeSubagent = (overrides: Partial<OrchestrationV2Subagent> = {}): OrchestrationV2Subagent =>
  ({
    id: NodeId.make("task:1"),
    threadId: ThreadId.make("a"),
    runId: RunId.make("ra"),
    parentNodeId: NodeId.make("node:parent"),
    origin: "app_owned",
    createdBy: "agent",
    driver: "codex",
    providerInstanceId: ProviderInstanceId.make("codex"),
    providerThreadId: null,
    childThreadId: ThreadId.make("child:1"),
    nativeTaskRef: null,
    prompt: "audit SkyCake auth",
    title: null,
    model: "gpt-5.4",
    status: "running",
    result: null,
    startedAt: null,
    completedAt: null,
    updatedAt: "2026-01-01T00:00:00.000Z" as never,
    promptOmitted: undefined,
    resultOmitted: undefined,
    ...overrides,
  }) as unknown as OrchestrationV2Subagent;

describe("AgentBrakes", () => {
  it.effect("counts recursive spawn depth and stops pathological recursion at maxHops", () =>
    Effect.gen(function* () {
      const brakes = yield* AgentBrakes.AgentBrakes;
      // A works for its user (depth 0); B and C are nested delegated spawns.
      const first = yield* spawn(thread("a"));
      expect(first.hop).toBe(1);
      yield* brakes.recordRun({
        threadId: ThreadId.make("b"),
        runId: RunId.make("rb"),
        hop: first.hop,
        chainId: first.chainId,
      });
      const second = yield* spawn(thread("b"));
      expect(second.hop).toBe(2);
      yield* brakes.recordRun({
        threadId: ThreadId.make("c"),
        runId: RunId.make("rc"),
        hop: second.hop,
        chainId: second.chainId,
      });

      const refused = failureOf(yield* Effect.exit(spawn(thread("c"))));
      expect(refused?.code).toBe("capability_denied");
      expect(refused?.message).toContain("delegation depth 3");
      expect(yield* refusals).toEqual([
        { operation: "delegate_task", action: "spawn", reason: "hop_limit" },
      ]);
      // A thread at work for its user starts a fresh depth-1 delegation.
      expect((yield* spawn(thread("a"))).hop).toBe(1);
    }).pipe(
      Effect.provide(
        layer(
          {
            a: { activeRunId: "ra" },
            b: { activeRunId: "rb" },
            c: { activeRunId: "rc" },
          },
          { maxHops: 2 },
        ),
      ),
    ),
  );

  it.effect(
    "allows legitimate multi-project corroboration past 4 messages without consuming depth",
    () => {
      const { runs, threads } = makeDynamicThreads([
        "openflightnav",
        "skycake",
        "sightline",
        "security",
      ]);
      runs.openflightnav = "user-run-1";
      let seq = 0;
      return Effect.gen(function* () {
        const brakes = yield* AgentBrakes.AgentBrakes;
        const forward = (from: string, to: string) =>
          send(from, [to]).pipe(
            Effect.tap(({ hop, chainId }) => {
              seq += 1;
              const nextRun = `run-${seq}`;
              runs[to] = nextRun;
              return brakes.recordRun({
                threadId: ThreadId.make(to),
                runId: RunId.make(nextRun),
                hop,
                chainId,
              });
            }),
          );

        // 7 cross-thread corroboration hops across 4 projects: none consume delegation depth.
        const hops: Array<number> = [];
        for (const [from, to] of [
          ["openflightnav", "skycake"],
          ["skycake", "sightline"],
          ["sightline", "security"],
          ["security", "sightline"],
          ["sightline", "skycake"],
          ["skycake", "openflightnav"],
          ["security", "openflightnav"],
        ] as const) {
          hops.push((yield* forward(from, to)).hop);
        }
        expect(hops).toEqual([0, 0, 0, 0, 0, 0, 0]);
        // Even after 7 corroboration messages, spawning a worker starts at depth 1 (not depth 8).
        expect((yield* spawn(thread("openflightnav"))).hop).toBe(1);
      }).pipe(Effect.provide(layer(threads, { maxHops: 4, wakeCooldownSeconds: 0 })));
    },
  );

  it.effect(
    "prevents depth laundering by carrying delegation depth across cross-thread messages",
    () =>
      Effect.gen(function* () {
        const brakes = yield* AgentBrakes.AgentBrakes;
        // Child is already at maxHops (2) and messages an existing helper thread.
        yield* brakes.recordRun({
          threadId: ThreadId.make("child"),
          runId: RunId.make("r-child"),
          hop: 2,
          chainId: "chain:root",
        });
        const msg = yield* send("child", ["helper"]);
        expect(msg.hop).toBe(2);
        yield* brakes.recordRun({
          threadId: ThreadId.make("helper"),
          runId: RunId.make("r-helper"),
          hop: msg.hop,
          chainId: msg.chainId,
        });
        // Helper cannot bypass maxHops by spawning on child's behalf.
        const refused = failureOf(yield* Effect.exit(spawn(thread("helper"))));
        expect(refused?.code).toBe("capability_denied");
        expect(refused?.message).toContain("delegation depth 3");
      }).pipe(
        Effect.provide(
          layer(
            {
              child: { activeRunId: "r-child" },
              helper: { activeRunId: "r-helper" },
            },
            { maxHops: 2, wakeCooldownSeconds: 0 },
          ),
        ),
      ),
  );

  it.effect(
    "stops two-agent ping-pong and three-agent ring cycles via directed edge cycle detection",
    () => {
      const { runs, threads } = makeDynamicThreads(["a", "b", "c"]);
      runs.a = "user-run";
      let run = 0;
      return Effect.gen(function* () {
        const brakes = yield* AgentBrakes.AgentBrakes;
        const reply = (from: string, to: string) =>
          send(from, [to]).pipe(
            Effect.tap(({ hop, chainId }) => {
              run += 1;
              const nextRun = `run-${run}`;
              runs[to] = nextRun;
              return brakes.recordRun({
                threadId: ThreadId.make(to),
                runId: RunId.make(nextRun),
                hop,
                chainId,
              });
            }),
          );
        // Two round trips pass (initial + 1 clarification); the 3rd repeat on a -> b is refused.
        for (const [from, to] of [
          ["a", "b"],
          ["b", "a"],
          ["a", "b"],
          ["b", "a"],
        ] as const) {
          yield* reply(from, to);
        }
        const pingPongRefused = failureOf(yield* Effect.exit(reply("a", "b")));
        expect(pingPongRefused?.code).toBe("capability_denied");
        expect(pingPongRefused?.message).toContain("reply loop");

        // A new user turn resets the chain, then a 3-node ring cycle (a -> b -> c -> a) is also stopped.
        runs.a = "user-run-2";
        for (const [from, to] of [
          ["a", "b"],
          ["b", "c"],
          ["c", "a"],
          ["a", "b"],
          ["b", "c"],
          ["c", "a"],
        ] as const) {
          yield* reply(from, to);
        }
        const ringRefused = failureOf(yield* Effect.exit(reply("a", "b")));
        expect(ringRefused?.code).toBe("capability_denied");
        expect(ringRefused?.message).toContain("reply loop");
        expect((yield* refusals).map((detail) => detail.reason)).toEqual([
          "cycle_detected",
          "cycle_detected",
        ]);
      }).pipe(Effect.provide(layer(threads, { maxHops: 6, wakeCooldownSeconds: 0 })));
    },
  );

  it.effect(
    "enforces per-chain message and spawn budgets without leaking counts on refusal",
    () => {
      const { runs, threads } = makeDynamicThreads(["a", "b", "c", "d", "e"]);
      runs.a = "user-run";
      return Effect.gen(function* () {
        // 3 distinct targets pass under maxChainMessages = 3; the 4th is refused.
        yield* send("a", ["b"]);
        yield* send("a", ["c"]);
        yield* send("a", ["d"]);
        const msgRefused = failureOf(yield* Effect.exit(send("a", ["e"])));
        expect(msgRefused?.code).toBe("capability_denied");
        expect(msgRefused?.message).toContain("3 cross-thread messages");

        // 2 spawns pass under maxChainSpawns = 2; the 3rd is refused without eating daily budget.
        yield* spawn(thread("a"));
        yield* spawn(thread("a"));
        const spawnRefused = failureOf(yield* Effect.exit(spawn(thread("a"))));
        expect(spawnRefused?.code).toBe("capability_denied");
        expect(spawnRefused?.message).toContain("2 delegated workers or threads");

        // A new user turn starts a fresh chain and can spend the remaining daily budget slot.
        runs.a = "user-run-2";
        yield* spawn(thread("a"));
        const dailyRefused = failureOf(yield* Effect.exit(spawn(thread("a"))));
        expect(dailyRefused?.message).toContain("started 3 threads today");
      }).pipe(
        Effect.provide(
          layer(threads, {
            maxChainMessages: 3,
            maxChainSpawns: 2,
            dailySpawnBudget: 3,
            wakeCooldownSeconds: 0,
          }),
        ),
      );
    },
  );

  it.effect(
    "prevents duplicate active delegations while allowing distinct targets and sequential reruns",
    () => {
      const active = fakeSubagent({
        id: NodeId.make("task:active"),
        prompt: "  audit   SkyCake auth ",
        childThreadId: ThreadId.make("child:skycake"),
        model: "gpt-5.4",
        status: "running",
      });
      const completed = fakeSubagent({
        id: NodeId.make("task:done"),
        prompt: "verify SightLine config",
        childThreadId: ThreadId.make("child:sightline"),
        model: "gpt-5.4",
        status: "completed",
        completedAt: "2026-01-01T00:05:00.000Z" as never,
      });
      return Effect.gen(function* () {
        // Exact duplicate (modulo whitespace) on the same project & model is refused.
        const dup = failureOf(
          yield* Effect.exit(
            spawn(thread("a"), false, {
              task: "audit SkyCake auth",
              projectId: "project:skycake",
              providerInstanceId: "codex",
              model: "gpt-5.4",
            }),
          ),
        );
        expect(dup?.code).toBe("capability_denied");
        expect(dup?.message).toContain("task:active");
        expect((yield* refusals)[0]?.reason).toBe("duplicate_delegation");

        // Different model (e.g. second opinion) is allowed concurrently.
        yield* spawn(thread("a"), false, {
          task: "audit SkyCake auth",
          projectId: "project:skycake",
          providerInstanceId: "codex",
          model: "gpt-5.4-mini",
        });
        // Different project is allowed concurrently.
        yield* spawn(thread("a"), false, {
          task: "audit SkyCake auth",
          projectId: "project:sightline",
          providerInstanceId: "codex",
          model: "gpt-5.4",
        });
        // Completed task can be re-delegated sequentially.
        yield* spawn(thread("a"), false, {
          task: "verify SightLine config",
          projectId: "project:sightline",
          providerInstanceId: "codex",
          model: "gpt-5.4",
        });
        // Receipt replay bypasses duplicate detection.
        yield* spawn(thread("a"), true, {
          task: "audit SkyCake auth",
          projectId: "project:skycake",
          providerInstanceId: "codex",
          model: "gpt-5.4",
        });
      }).pipe(
        Effect.provide(
          layer({
            a: { activeRunId: "ra", subagents: [active, completed] },
            "child:skycake": { projectId: "project:skycake" },
            "child:sightline": { projectId: "project:sightline" },
          }),
        ),
      );
    },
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
      expect((yield* Fiber.join(second)).hop).toBe(0);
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
    }).pipe(Effect.provide(layer({ a: {} }, { dailySpawnBudget: 3, maxChainSpawns: 10 }))),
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
    }).pipe(Effect.provide(layer({ a: {} }, { dailySpawnBudget: 2, maxChainSpawns: 10 }))),
  );

  it.effect(
    "counts a linked environment's spawn depth from its header and preserves depth on sends",
    () =>
      Effect.gen(function* () {
        const linked = (hop: number): AgentBrakes.BrakeSender => ({
          kind: "linked",
          key: "linked:peer/thread-x",
          hop,
        });
        expect((yield* spawn(linked(3))).hop).toBe(4);
        expect(failureOf(yield* Effect.exit(spawn(linked(4))))?.message).toContain(
          "delegation depth 5",
        );
        // Cross-environment send preserves caller depth and detects repeated sends to the same peer thread.
        const scope = { thread: { threadId: ThreadId.make("a") } } as McpInvocationScope;
        yield* (yield* AgentBrakes.AgentBrakes).recordRun({
          threadId: ThreadId.make("a"),
          runId: RunId.make("ra"),
          hop: 2,
          chainId: "chain:remote-test",
        });
        expect(
          yield* AgentBrakes.beforeForwarding(
            scope,
            "t3_thread_send",
            "peer",
            undefined,
            "t-remote",
          ),
        ).toBe(2);
        expect(
          yield* AgentBrakes.beforeForwarding(
            scope,
            "t3_thread_send",
            "peer",
            undefined,
            "t-remote",
          ),
        ).toBe(2);
        expect(
          failureOf(
            yield* Effect.exit(
              AgentBrakes.beforeForwarding(scope, "t3_thread_send", "peer", undefined, "t-remote"),
            ),
          )?.message,
        ).toContain("reply loop");
      }).pipe(Effect.provide(layer({ a: { activeRunId: "ra" } }, { maxHops: 4 }))),
  );

  it.effect("blocks depth laundering via empty-thread launch followed by t3_thread_send", () =>
    Effect.gen(function* () {
      const brakes = yield* AgentBrakes.AgentBrakes;
      // Caller at depth 1 spawns an empty thread (no initial run), so depth floor = 2 is recorded.
      yield* brakes.recordRun({
        threadId: ThreadId.make("a"),
        runId: RunId.make("ra"),
        hop: 1,
        chainId: "chain:launder",
      });
      const spawned = yield* spawn(thread("a"));
      expect(spawned.hop).toBe(2);
      yield* brakes.recordThreadSpawn({
        threadId: ThreadId.make("emptyChild"),
        hop: spawned.hop,
        chainId: spawned.chainId,
      });

      // Caller sends a message to emptyChild; hop must stay promoted to 2 (not laundered back to 1).
      const sent = yield* send("a", ["emptyChild"]);
      expect(sent.hop).toBe(2);
      yield* brakes.recordRun({
        threadId: ThreadId.make("emptyChild"),
        runId: RunId.make("rc1"),
        hop: sent.hop,
        chainId: sent.chainId,
      });
      // emptyChild trying to spawn again hits depth 3 > maxHops (2) and is blocked.
      const refused = failureOf(yield* Effect.exit(spawn(thread("emptyChild"))));
      expect(refused?.code).toBe("capability_denied");
      expect(refused?.message).toContain("delegation depth 3");

      // A follow-up t3_thread_send from depth-1 parent to depth-2 emptyChild in the same chain
      // must NOT lower emptyChild's depth back to 1.
      const followUp = yield* send("a", ["emptyChild"]);
      expect(followUp.hop).toBe(2);
    }).pipe(
      Effect.provide(
        layer(
          {
            a: { activeRunId: "ra" },
            emptyChild: { activeRunId: "rc1" },
          },
          { maxHops: 2, wakeCooldownSeconds: 0 },
        ),
      ),
    ),
  );

  it.effect(
    "scopes linked chains via T3-Agent-Chain and does not lock out external MCP clients",
    () =>
      Effect.gen(function* () {
        const brakes = yield* AgentBrakes.AgentBrakes;
        // External human-driven MCP client (kind: "client") is exempt from agent-loop cycle caps.
        const mcpClient: AgentBrakes.BrakeSender = { kind: "client", key: "client:oauth-1" };
        for (let i = 0; i < 4; i++) {
          yield* brakes.admit({
            action: "message",
            operation: "t3_thread_send",
            sender: mcpClient,
            targets: [ThreadId.make("target")],
          });
        }

        // Linked environment with T3-Agent-Chain: turn 1 hits cycle on 3rd send; turn 2 with a new chainId succeeds.
        const linkedTurn1: AgentBrakes.BrakeSender = {
          kind: "linked",
          key: "linked:env1/thread-a",
          hop: 0,
          chainId: "chain:env1:run-1",
        };
        yield* brakes.admit({
          action: "message",
          operation: "t3_thread_send",
          sender: linkedTurn1,
          targets: [ThreadId.make("target")],
        });
        yield* brakes.admit({
          action: "message",
          operation: "t3_thread_send",
          sender: linkedTurn1,
          targets: [ThreadId.make("target")],
        });
        expect(
          failureOf(
            yield* Effect.exit(
              brakes.admit({
                action: "message",
                operation: "t3_thread_send",
                sender: linkedTurn1,
                targets: [ThreadId.make("target")],
              }),
            ),
          )?.message,
        ).toContain("reply loop");

        const linkedTurn2: AgentBrakes.BrakeSender = {
          ...linkedTurn1,
          chainId: "chain:env1:run-2",
        };
        yield* brakes.admit({
          action: "message",
          operation: "t3_thread_send",
          sender: linkedTurn2,
          targets: [ThreadId.make("target")],
        });

        // Forwarded t3_thread_send retries with the same clientRequestId do not double-charge or trip cycle_detected.
        const scope = { thread: { threadId: ThreadId.make("a") } } as McpInvocationScope;
        for (let i = 0; i < 4; i++) {
          expect(
            yield* AgentBrakes.beforeForwarding(
              scope,
              "t3_thread_send",
              "peer",
              "req-retry-1",
              "t-1",
            ),
          ).toBe(0);
        }
      }).pipe(
        Effect.provide(
          layer(
            { a: { activeRunId: "ra" }, target: { activeRunId: "rt" } },
            { maxHops: 4, wakeCooldownSeconds: 0 },
          ),
        ),
      ),
  );

  it.effect(
    "blocks concurrent in-flight identical delegations and distinguishes remote projects",
    () =>
      Effect.gen(function* () {
        const brakes = yield* AgentBrakes.AgentBrakes;
        const dedup = {
          task: "audit SkyCake",
          projectId: "project:skycake",
          providerInstanceId: "codex",
          model: "gpt-5.4",
        };
        // First call reserves in-flight dedup; a parallel identical call before dispatch commits is refused.
        const first = yield* brakes.admit({
          action: "spawn",
          operation: "delegate_task",
          sender: thread("a"),
          dedup,
        });
        const racing = failureOf(
          yield* Effect.exit(
            brakes.admit({
              action: "spawn",
              operation: "delegate_task",
              sender: thread("a"),
              dedup,
            }),
          ),
        );
        expect(racing?.code).toBe("capability_denied");
        expect(racing?.message).toContain("already starting");
        // Releasing in-flight reservation allows a subsequent call if no active subagent exists.
        yield* first.releaseDedup ?? Effect.void;
        const afterRelease = yield* brakes.admit({
          action: "spawn",
          operation: "delegate_task",
          sender: thread("a"),
          dedup,
        });
        yield* afterRelease.releaseDedup ?? Effect.void;
      }).pipe(Effect.provide(layer({ a: { activeRunId: "ra" } }))),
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

  it("is sent only past hop 0, and T3-Agent-Chain is parsed only for linked clients", () => {
    expect(hopHeader(0)).toEqual({});
    expect(hopHeader(3)).toEqual({ [AGENT_HOP_HEADER]: "3" });
    expect(chainHeader(undefined)).toEqual({});
    expect(chainHeader("chain:thread:a:r1")).toEqual({ [AGENT_CHAIN_HEADER]: "chain:thread:a:r1" });
    expect(
      withAgentHop(scope(true), {
        [AGENT_HOP_HEADER]: "2",
        [AGENT_CHAIN_HEADER]: "chain:thread:a:r1",
      }).client?.agentChain,
    ).toBe("chain:thread:a:r1");
    expect(
      withAgentHop(scope(false), { [AGENT_CHAIN_HEADER]: "chain:thread:a:r1" }).client?.agentChain,
    ).toBe(undefined);
  });
});
