import type { HookInput } from "@anthropic-ai/claude-agent-sdk";
import { describe, expect, it } from "@effect/vitest";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2AppThread } from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ProjectionStore from "../../orchestration-v2/ProjectionStore.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import * as ServerSettings from "../../serverSettings.ts";
import * as AgentDiscipline from "./AgentDiscipline.ts";

const threadId = ThreadId.make("thread-budget");
const signal = new AbortController().signal;

const layer = (tags: ReadonlyArray<string> = []) =>
  AgentDiscipline.layer.pipe(
    Layer.provide(ServerSettings.layerTest({})),
    Layer.provide(SqlitePersistence.layerMemory),
    Layer.provide(
      Layer.mock(ProjectionStore.ProjectionStoreV2)({
        getThreadRecords: () =>
          Effect.succeed({
            thread: { id: threadId, tags } as unknown as OrchestrationV2AppThread,
            subagents: [],
          }) as never,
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
