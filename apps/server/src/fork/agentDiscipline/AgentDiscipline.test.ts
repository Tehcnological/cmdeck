import type { HookInput } from "@anthropic-ai/claude-agent-sdk";
import { describe, expect, it } from "@effect/vitest";
import { NodeId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { isLiveSubagentStatus } from "@t3tools/contracts/fork";
import type {
  OrchestrationV2AppThread,
  OrchestrationV2Subagent,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as SqlClient from "effect/sql/SqlClient";

import * as ProjectionStore from "../../orchestration-v2/ProjectionStore.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import * as ServerSettings from "../../serverSettings.ts";
import * as AgentDiscipline from "./AgentDiscipline.ts";

const threadId = ThreadId.make("thread-budget");
const signal = new AbortController().signal;

const subagentRow = (
  id: string,
  fields: Partial<OrchestrationV2Subagent> = {},
): OrchestrationV2Subagent =>
  ({
    id: NodeId.make(id),
    threadId,
    origin: "app_owned",
    status: "running",
    childThreadId: null,
    ...fields,
  }) as unknown as OrchestrationV2Subagent;

const layer = (
  tags: ReadonlyArray<string> = [],
  subagents: ReadonlyArray<OrchestrationV2Subagent> = [],
) =>
  AgentDiscipline.layer.pipe(
    Layer.provideMerge(ServerSettings.layerTest({})),
    Layer.provideMerge(SqlitePersistence.layerMemory),
    Layer.provideMerge(
      Layer.mock(ProjectionStore.ProjectionStoreV2)({
        getThreadRecords: () =>
          Effect.succeed({
            thread: { id: threadId, tags } as unknown as OrchestrationV2AppThread,
            subagents,
          }) as never,
      }),
    ),
  );

const dynamicLayer = (
  subagentsRef: Ref.Ref<ReadonlyArray<OrchestrationV2Subagent>>,
  tags: ReadonlyArray<string> = [],
) =>
  AgentDiscipline.layer.pipe(
    Layer.provideMerge(ServerSettings.layerTest({})),
    Layer.provideMerge(SqlitePersistence.layerMemory),
    Layer.provideMerge(
      Layer.mock(ProjectionStore.ProjectionStoreV2)({
        getThreadRecords: () =>
          Ref.get(subagentsRef).pipe(
            Effect.map(
              (subagents) =>
                ({
                  thread: { id: threadId, tags } as unknown as OrchestrationV2AppThread,
                  subagents,
                }) as never,
            ),
          ),
      }),
    ),
  );

let toolUses = 0;
const agentCall = (prompt: string, toolUseId = `tool-${++toolUses}`): HookInput =>
  ({
    hook_event_name: "PreToolUse",
    tool_name: "Agent",
    tool_input: { description: "look", prompt },
    tool_use_id: toolUseId,
    session_id: "session",
    transcript_path: "",
    cwd: "",
  }) as HookInput;

const event = (hook_event_name: string, fields: object = {}): HookInput =>
  ({
    hook_event_name,
    session_id: "session",
    transcript_path: "",
    cwd: "",
    ...fields,
  }) as HookInput;

const denied = (output: unknown) =>
  (output as { hookSpecificOutput?: { permissionDecision?: string } }).hookSpecificOutput
    ?.permissionDecision === "deny";

describe("AgentDiscipline.claudeHooks", () => {
  it.effect("refuses parallel Agent calls past the cap until one finishes", () =>
    Effect.gen(function* () {
      const discipline = yield* AgentDiscipline.AgentDiscipline;
      const hooks = discipline.claudeHooks(threadId);
      const preToolUse = hooks.PreToolUse![0]!.hooks[0]!;
      const subagentStart = hooks.SubagentStart![0]!.hooks[0]!;
      const subagentStop = hooks.SubagentStop![0]!.hooks[0]!;

      const burst = yield* Effect.forEach(
        [1, 2, 3],
        (index) =>
          Effect.promise(() => preToolUse(agentCall(`task ${index}`), undefined, { signal })),
        { concurrency: "unbounded" },
      );
      expect(burst.map(denied)).toEqual([false, false, true]);

      const justified = yield* Effect.promise(() =>
        preToolUse(
          agentCall(
            "Budget justification: the two audits disagree on the cache owner, so a third reads it.",
          ),
          undefined,
          { signal },
        ),
      );
      expect(denied(justified)).toBe(false);

      // Three running now; two finishing leaves one, so one more fits.
      for (let started = 0; started < 3; started++) {
        yield* Effect.promise(() => subagentStart(event("SubagentStart"), undefined, { signal }));
      }
      yield* Effect.promise(() => subagentStop(event("SubagentStop"), undefined, { signal }));
      yield* Effect.promise(() => subagentStop(event("SubagentStop"), undefined, { signal }));
      const after = yield* Effect.promise(() =>
        preToolUse(agentCall("task 4"), undefined, { signal }),
      );
      expect(denied(after)).toBe(false);
    }).pipe(Effect.provide(layer())),
  );

  it.effect("frees the slot of a launch that is denied or fails before a subagent starts", () =>
    Effect.gen(function* () {
      const discipline = yield* AgentDiscipline.AgentDiscipline;
      const hooks = discipline.claudeHooks(threadId);
      const preToolUse = hooks.PreToolUse![0]!.hooks[0]!;
      const failed = hooks.PostToolUseFailure![0]!.hooks[0]!;
      const batchEnded = hooks.PostToolBatch![0]!.hooks[0]!;
      const call = (id: string) =>
        Effect.promise(() => preToolUse(agentCall(`task ${id}`, id), undefined, { signal }));

      expect(denied(yield* call("a"))).toBe(false);
      expect(denied(yield* call("b"))).toBe(false);
      // The adapter denies `a` after the hook passed it; `b` fails before starting.
      yield* Effect.promise(() =>
        failed(event("PostToolUseFailure", { tool_name: "Agent", tool_use_id: "b" }), "b", {
          signal,
        }),
      );
      yield* Effect.promise(() =>
        batchEnded(
          event("PostToolBatch", {
            tool_calls: [{ tool_name: "Agent", tool_input: {}, tool_use_id: "a" }],
          }),
          undefined,
          { signal },
        ),
      );
      expect(denied(yield* call("c"))).toBe(false);
    }).pipe(Effect.provide(layer())),
  );

  it.effect("follows a thread's own cap tag", () =>
    Effect.gen(function* () {
      const discipline = yield* AgentDiscipline.AgentDiscipline;
      const preToolUse = discipline.claudeHooks(threadId).PreToolUse![0]!.hooks[0]!;
      const first = yield* Effect.promise(() =>
        preToolUse(agentCall("task"), undefined, { signal }),
      );
      expect(denied(first)).toBe(true);
    }).pipe(Effect.provide(layer(["subagent-cap:0"]))),
  );
});

describe("AgentDiscipline.guidance", () => {
  it.effect("guides native-tool drivers and leaves ACP drivers alone", () =>
    Effect.gen(function* () {
      const discipline = yield* AgentDiscipline.AgentDiscipline;
      const claude = yield* discipline.guidance({
        threadId,
        driver: ProviderDriverKind.make("claudeAgent"),
      });
      expect(claude.join("\n")).toContain("Subagent budget: at most 2");
      const antigravity = yield* discipline.guidance({
        threadId,
        driver: ProviderDriverKind.make("antigravity"),
      });
      expect(antigravity).toEqual([]);
    }).pipe(Effect.provide(layer())),
  );

  it.effect("gives a new thread's first turn the cap its draft picked", () =>
    Effect.gen(function* () {
      const discipline = yield* AgentDiscipline.AgentDiscipline;
      const claude = ProviderDriverKind.make("claudeAgent");
      yield* discipline.setDraftCap(threadId, 6);
      expect(yield* discipline.draftCap(threadId)).toBe(6);
      expect((yield* discipline.guidance({ threadId, driver: claude })).join("\n")).toContain(
        "Subagent budget: at most 6",
      );
      yield* discipline.setDraftCap(threadId, null);
      expect((yield* discipline.threadBudget(threadId)).cap).toBe(2);
    }).pipe(Effect.provide(layer())),
  );

  it.effect("lets a thread's own cap tag win over its draft's", () =>
    Effect.gen(function* () {
      const discipline = yield* AgentDiscipline.AgentDiscipline;
      yield* discipline.setDraftCap(threadId, "off");
      expect((yield* discipline.threadBudget(threadId)).cap).toBe(0);
    }).pipe(Effect.provide(layer(["subagent-cap:0"]))),
  );
});

describe("AgentDiscipline subagent capacity recovery", () => {
  it("treats settled idle subagents as inactive, not live capacity", () => {
    expect(isLiveSubagentStatus("pending")).toBe(true);
    expect(isLiveSubagentStatus("running")).toBe(true);
    expect(isLiveSubagentStatus("waiting")).toBe(true);
    expect(isLiveSubagentStatus("idle")).toBe(false);
    expect(isLiveSubagentStatus("completed")).toBe(false);
    expect(isLiveSubagentStatus("failed")).toBe(false);
    expect(isLiveSubagentStatus("cancelled")).toBe(false);
    expect(isLiveSubagentStatus("interrupted")).toBe(false);
  });

  it.effect("does not count settled idle provider-native or held app-owned subagents as live", () =>
    Effect.gen(function* () {
      const discipline = yield* AgentDiscipline.AgentDiscipline;
      const budget = yield* discipline.threadBudget(threadId);
      expect(budget.native).toBe(0);
      expect(budget.delegated).toBe(0);
      expect(
        yield* discipline.delegationRefusal({ threadId, task: "next worker after idle ones" }),
      ).toBeUndefined();
    }).pipe(
      Effect.provide(
        layer(
          [],
          [
            subagentRow("native-1", { origin: "provider_native", status: "idle" }),
            subagentRow("native-2", { origin: "provider_native", status: "idle" }),
            subagentRow("held-1", { origin: "app_owned", status: "idle" }),
          ],
        ),
      ),
    ),
  );

  it.effect(
    "handles duplicate SubagentStart and duplicate SubagentStop idempotently by agent_id",
    () =>
      Effect.gen(function* () {
        const discipline = yield* AgentDiscipline.AgentDiscipline;
        const hooks = discipline.claudeHooks(threadId);
        const preToolUse = hooks.PreToolUse![0]!.hooks[0]!;
        const subagentStart = hooks.SubagentStart![0]!.hooks[0]!;
        const subagentStop = hooks.SubagentStop![0]!.hooks[0]!;

        // Admit 2 agents, fire duplicate SubagentStart for ag-1
        expect(
          denied(
            yield* Effect.promise(() => preToolUse(agentCall("a", "tu-1"), "tu-1", { signal })),
          ),
        ).toBe(false);
        expect(
          denied(
            yield* Effect.promise(() => preToolUse(agentCall("b", "tu-2"), "tu-2", { signal })),
          ),
        ).toBe(false);
        yield* Effect.promise(() =>
          subagentStart(event("SubagentStart", { agent_id: "ag-1" }), undefined, { signal }),
        );
        yield* Effect.promise(() =>
          subagentStart(event("SubagentStart", { agent_id: "ag-1" }), undefined, { signal }),
        );
        yield* Effect.promise(() =>
          subagentStart(event("SubagentStart", { agent_id: "ag-2" }), undefined, { signal }),
        );

        // Duplicate SubagentStop for ag-1 must free ONLY 1 slot (ag-2 still active => 1/2 running)
        yield* Effect.promise(() =>
          subagentStop(event("SubagentStop", { agent_id: "ag-1" }), undefined, { signal }),
        );
        yield* Effect.promise(() =>
          subagentStop(event("SubagentStop", { agent_id: "ag-1" }), undefined, { signal }),
        );

        // 1 slot free => tu-3 allowed (2/2 running), tu-4 refused!
        expect(
          denied(
            yield* Effect.promise(() => preToolUse(agentCall("c", "tu-3"), "tu-3", { signal })),
          ),
        ).toBe(false);
        expect(
          denied(
            yield* Effect.promise(() => preToolUse(agentCall("d", "tu-4"), "tu-4", { signal })),
          ),
        ).toBe(true);
      }).pipe(Effect.provide(layer())),
  );

  it.effect(
    "releases Claude reservation on PostToolUse when SubagentStart and PostToolBatch do not fire",
    () =>
      Effect.gen(function* () {
        const discipline = yield* AgentDiscipline.AgentDiscipline;
        const hooks = discipline.claudeHooks(threadId);
        const preToolUse = hooks.PreToolUse![0]!.hooks[0]!;
        const postToolUse = hooks.PostToolUse?.[0]?.hooks[0];
        expect(postToolUse).toBeDefined();

        expect(
          denied(
            yield* Effect.promise(() => preToolUse(agentCall("a", "tu-1"), "tu-1", { signal })),
          ),
        ).toBe(false);
        expect(
          denied(
            yield* Effect.promise(() => preToolUse(agentCall("b", "tu-2"), "tu-2", { signal })),
          ),
        ).toBe(false);
        yield* Effect.promise(() =>
          postToolUse!(event("PostToolUse", { tool_name: "Agent", tool_use_id: "tu-1" }), "tu-1", {
            signal,
          }),
        );
        yield* Effect.promise(() =>
          postToolUse!(event("PostToolUse", { tool_name: "Agent", tool_use_id: "tu-2" }), "tu-2", {
            signal,
          }),
        );

        expect(
          denied(
            yield* Effect.promise(() => preToolUse(agentCall("c", "tu-3"), "tu-3", { signal })),
          ),
        ).toBe(false);
      }).pipe(Effect.provide(layer())),
  );

  it.effect(
    "recovers Claude native capacity when subagents are cancelled/failed/interrupted without SubagentStop",
    () =>
      Effect.gen(function* () {
        const subagentsRef = yield* Ref.make<ReadonlyArray<OrchestrationV2Subagent>>([]);
        yield* Effect.gen(function* () {
          const discipline = yield* AgentDiscipline.AgentDiscipline;
          const hooks = discipline.claudeHooks(threadId);
          const preToolUse = hooks.PreToolUse![0]!.hooks[0]!;
          const subagentStart = hooks.SubagentStart![0]!.hooks[0]!;

          // Wave 1: 2 native subagents start, then get cancelled/failed in projection WITHOUT SubagentStop
          expect(
            denied(
              yield* Effect.promise(() =>
                preToolUse(agentCall("w1-a", "tu-1"), "tu-1", { signal }),
              ),
            ),
          ).toBe(false);
          expect(
            denied(
              yield* Effect.promise(() =>
                preToolUse(agentCall("w1-b", "tu-2"), "tu-2", { signal }),
              ),
            ),
          ).toBe(false);
          yield* Effect.promise(() =>
            subagentStart(event("SubagentStart", { agent_id: "ag-1" }), undefined, { signal }),
          );
          yield* Effect.promise(() =>
            subagentStart(event("SubagentStart", { agent_id: "ag-2" }), undefined, { signal }),
          );
          yield* Ref.set(subagentsRef, [
            subagentRow("derived-node-1", {
              origin: "provider_native",
              status: "cancelled",
              nativeTaskRef: {
                driver: ProviderDriverKind.make("claudeAgent"),
                nativeId: "ag-1",
                strength: "strong",
              },
            }),
            subagentRow("derived-node-2", {
              origin: "provider_native",
              status: "interrupted",
              nativeTaskRef: {
                driver: ProviderDriverKind.make("claudeAgent"),
                nativeId: "ag-2",
                strength: "strong",
              },
            }),
          ]);

          // Wave 2: capacity must recover completely via nativeTaskRef.nativeId even though SubagentStop never fired
          expect(
            denied(
              yield* Effect.promise(() =>
                preToolUse(agentCall("w2-a", "tu-3"), "tu-3", { signal }),
              ),
            ),
          ).toBe(false);
          expect(
            denied(
              yield* Effect.promise(() =>
                preToolUse(agentCall("w2-b", "tu-4"), "tu-4", { signal }),
              ),
            ),
          ).toBe(false);

          // Simulated Claude query restart (new claudeHooks) replaces any dead prior tracker
          const freshHooks = discipline.claudeHooks(threadId);
          const freshPreToolUse = freshHooks.PreToolUse![0]!.hooks[0]!;
          expect((yield* discipline.threadBudget(threadId)).native).toBe(0);
          expect(
            denied(
              yield* Effect.promise(() =>
                freshPreToolUse(agentCall("w3-a", "tu-5"), "tu-5", { signal }),
              ),
            ),
          ).toBe(false);
          expect(
            denied(
              yield* Effect.promise(() =>
                freshPreToolUse(agentCall("w3-b", "tu-6"), "tu-6", { signal }),
              ),
            ),
          ).toBe(false);
        }).pipe(Effect.provide(dynamicLayer(subagentsRef)));
      }),
  );

  it.effect(
    "recovers delegated capacity immediately when child runs are terminal before parent projection finalizes",
    () =>
      Effect.gen(function* () {
        const child1 = ThreadId.make("child-done-1");
        const child2 = ThreadId.make("child-fail-2");
        const child3 = ThreadId.make("child-orphan-deleted");
        const subagentsRef = yield* Ref.make<ReadonlyArray<OrchestrationV2Subagent>>([
          subagentRow("task-1", { origin: "app_owned", status: "running", childThreadId: child1 }),
          subagentRow("task-2", { origin: "app_owned", status: "running", childThreadId: child2 }),
          subagentRow("task-3", { origin: "app_owned", status: "running", childThreadId: child3 }),
        ]);
        yield* Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          // Seed child1 (completed run), child2 (failed run), and omit child3 (deleted/orphaned thread)
          yield* sql`INSERT INTO orchestration_v2_projection_threads
          (thread_id, project_id, title, default_provider, runtime_mode, interaction_mode,
           created_at, updated_at, deleted_at, archived_at, payload_json)
          VALUES
          (${child1}, 'p1', 'c1', 'antigravity', 'full-access', 'default', '2027-01-01T00:00:00Z', '2027-01-01T00:00:00Z', NULL, NULL, '{}'),
          (${child2}, 'p1', 'c2', 'antigravity', 'full-access', 'default', '2027-01-01T00:00:00Z', '2027-01-01T00:00:00Z', NULL, NULL, '{}')`;
          yield* sql`INSERT INTO orchestration_v2_projection_runs
          (run_id, thread_id, ordinal, provider, status, requested_at, completed_at, payload_json)
          VALUES
          ('run-1', ${child1}, 1, 'antigravity', 'completed', '2027-01-01T00:00:00Z', '2027-01-01T00:01:00Z', '{}'),
          ('run-2', ${child2}, 1, 'antigravity', 'failed', '2027-01-01T00:00:00Z', '2027-01-01T00:01:00Z', '{}')`;

          const discipline = yield* AgentDiscipline.AgentDiscipline;
          const budget = yield* discipline.threadBudget(threadId);
          expect(budget.delegated).toBe(0);
          expect(
            yield* discipline.delegationRefusal({ threadId, task: "replacement worker" }),
          ).toBeUndefined();
        }).pipe(Effect.provide(dynamicLayer(subagentsRef)));
      }),
  );

  it.effect(
    "atomically prevents parallel delegate_task oversubscription and releases on failure/double-release",
    () =>
      Effect.gen(function* () {
        const discipline = yield* AgentDiscipline.AgentDiscipline;
        // 5 concurrent acquireDelegationSlot calls against cap=2 -> strictly 2 admitted, 3 refused!
        const results = yield* Effect.forEach(
          [1, 2, 3, 4, 5],
          (index) =>
            discipline.acquireDelegationSlot({ threadId, task: `parallel worker ${index}` }),
          { concurrency: "unbounded" },
        );
        const admitted = results.filter((r) => r.admitted);
        const refused = results.filter((r) => !r.admitted);
        expect(admitted).toHaveLength(2);
        expect(refused).toHaveLength(3);

        // Unified accounting: Claude native PreToolUse must also see the 2 in-flight delegate_task slots!
        const hooks = discipline.claudeHooks(threadId);
        const preToolUse = hooks.PreToolUse![0]!.hooks[0]!;
        expect(
          denied(
            yield* Effect.promise(() =>
              preToolUse(agentCall("blocked native", "tu-blocked"), "tu-blocked", { signal }),
            ),
          ),
        ).toBe(true);

        // Idempotent double-release of slot 0 must free ONLY 1 slot (not 2!)
        yield* admitted[0]!.release;
        yield* admitted[0]!.release;
        expect((yield* discipline.threadBudget(threadId)).delegated).toBe(1);

        // 1 slot free -> next acquisition succeeds, and releasing both returns to 0
        const replacement = yield* discipline.acquireDelegationSlot({
          threadId,
          task: "replacement",
        });
        expect(replacement.admitted).toBe(true);
        yield* admitted[1]!.release;
        if (replacement.admitted) yield* replacement.release;
        expect((yield* discipline.threadBudget(threadId)).delegated).toBe(0);
      }).pipe(Effect.provide(layer())),
  );

  it.effect(
    "recovers remote/lost-connection subagents immediately upon noteSubagentSettled (idempotent)",
    () =>
      Effect.gen(function* () {
        const subagentsRef = yield* Ref.make<ReadonlyArray<OrchestrationV2Subagent>>([
          subagentRow("remote-1", {
            origin: "app_owned",
            status: "running",
            childThreadId: null,
            remoteChild: {
              environmentId: "env-remote" as never,
              threadId: ThreadId.make("r-1"),
              label: "Remote",
            },
          }),
          subagentRow("remote-2", {
            origin: "app_owned",
            status: "running",
            childThreadId: null,
            remoteChild: {
              environmentId: "env-remote" as never,
              threadId: ThreadId.make("r-2"),
              label: "Remote",
            },
          }),
        ]);
        yield* Effect.gen(function* () {
          const discipline = yield* AgentDiscipline.AgentDiscipline;
          expect((yield* discipline.threadBudget(threadId)).delegated).toBe(2);
          // Duplicate settlement notifications for remote-1 free strictly remote-1 (remote-2 stays active)
          discipline.noteSubagentSettled(threadId, "remote-1");
          discipline.noteSubagentSettled(threadId, "remote-1");
          expect((yield* discipline.threadBudget(threadId)).delegated).toBe(1);
          expect(
            yield* discipline.delegationRefusal({ threadId, task: "next remote" }),
          ).toBeUndefined();
        }).pipe(Effect.provide(dynamicLayer(subagentsRef)));
      }),
  );

  it.effect(
    "allows repeated waves beyond cap=2 over time after restart and concurrent completions",
    () =>
      Effect.gen(function* () {
        const subagentsRef = yield* Ref.make<ReadonlyArray<OrchestrationV2Subagent>>([
          subagentRow("old-1", { origin: "provider_native", status: "idle" }),
          subagentRow("old-2", { origin: "provider_native", status: "completed" }),
          subagentRow("old-3", { origin: "app_owned", status: "failed" }),
          subagentRow("old-4", { origin: "app_owned", status: "cancelled" }),
          subagentRow("old-5", { origin: "app_owned", status: "interrupted" }),
        ]);
        // Fresh AgentDiscipline layer simulates application restart over persisted projection rows
        yield* Effect.gen(function* () {
          const discipline = yield* AgentDiscipline.AgentDiscipline;
          for (let wave = 1; wave <= 4; wave++) {
            expect((yield* discipline.threadBudget(threadId)).delegated).toBe(0);
            expect(
              yield* discipline.delegationRefusal({ threadId, task: `wave ${wave} a` }),
            ).toBeUndefined();
            // Both slots become active
            const liveA = subagentRow(`wave-${wave}-a`, {
              origin: "app_owned",
              status: "running",
              childThreadId: null,
            });
            const liveB = subagentRow(`wave-${wave}-b`, {
              origin: "app_owned",
              status: "running",
              childThreadId: null,
            });
            yield* Ref.update(subagentsRef, (prev) => [...prev, liveA, liveB]);
            // At cap=2, a 3rd simultaneous worker is refused
            expect(
              yield* discipline.delegationRefusal({ threadId, task: `wave ${wave} c` }),
            ).toContain("2 of 2");
            // Both complete concurrently -> capacity returns to 0/2
            yield* Ref.update(subagentsRef, (prev) =>
              prev.map((s) =>
                s.id === liveA.id || s.id === liveB.id
                  ? ({
                      ...s,
                      status: wave % 2 === 0 ? "cancelled" : "completed",
                    } as OrchestrationV2Subagent)
                  : s,
              ),
            );
          }
        }).pipe(Effect.provide(dynamicLayer(subagentsRef)));
      }),
  );
});
