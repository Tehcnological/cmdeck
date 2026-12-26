import type { HookCallback, HookCallbackMatcher, HookEvent } from "@anthropic-ai/claude-agent-sdk";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  AgentDisciplineError,
  type AgentDisciplineSettings,
  DEFAULT_AGENT_DISCIPLINE,
  type DraftSubagentCap,
  isLiveSubagentStatus,
  threadReviewRounds,
  threadSubagentCap,
  withDraftSubagentCap,
} from "@t3tools/contracts/fork";
import type { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import { errorTag } from "@t3tools/shared/errorTag";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";

import * as ProjectionStore from "../../orchestration-v2/ProjectionStore.ts";
import * as ServerSettings from "../../serverSettings.ts";
import { budgetRefusal, GUIDED_DRIVERS, guidanceEntries } from "./logic.ts";

export interface ThreadBudget {
  readonly settings: AgentDisciplineSettings;
  readonly cap: number | null;
  /** Live subagents the projection holds, by where they came from. */
  readonly native: number;
  readonly delegated: number;
  readonly reviewRounds: number;
}

export type ClaudeBudgetHooks = Partial<Record<HookEvent, Array<HookCallbackMatcher>>>;

export class AgentDiscipline extends Context.Service<
  AgentDiscipline,
  {
    readonly threadBudget: (threadId: ThreadId) => Effect.Effect<ThreadBudget>;
    /** Why `delegate_task` may not start another task here, or undefined. */
    readonly delegationRefusal: (input: {
      readonly threadId: ThreadId;
      readonly task: string;
    }) => Effect.Effect<string | undefined>;
    /**
     * Hooks that hold one Claude query's native subagents to the budget. The count lives with the
     * query, so a restarted process never inherits subagents that died with the old one.
     */
    readonly claudeHooks: (threadId: ThreadId) => ClaudeBudgetHooks;
    /** The review round cap the PR watch applies; null when off. */
    readonly reviewRoundCap: Effect.Effect<number | null>;
    readonly guidance: (input: {
      readonly threadId: ThreadId;
      readonly driver: ProviderDriverKind | undefined;
    }) => Effect.Effect<ReadonlyArray<string>>;
    /** The cap a new-thread draft picked before its thread existed; null is the default. */
    readonly draftCap: (threadId: ThreadId) => Effect.Effect<DraftSubagentCap>;
    readonly setDraftCap: (
      threadId: ThreadId,
      cap: DraftSubagentCap,
    ) => Effect.Effect<void, AgentDisciplineError>;
  }
>()("t3/fork/agentDiscipline/AgentDiscipline") {}

const CLAUDE_SUBAGENT_TOOLS = "^(Agent|Task)$";

const make = Effect.gen(function* () {
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const sql = yield* SqlClient.SqlClient;
  const runPromise = Effect.runPromiseWith(yield* Effect.context<never>());

  const settingsNow = serverSettings.getSettings.pipe(
    Effect.map((settings) => settings.cmdeck.agentDiscipline),
    Effect.orElseSucceed((): AgentDisciplineSettings => DEFAULT_AGENT_DISCIPLINE),
  );

  const draftCap = Effect.fn("AgentDiscipline.draftCap")(function* (threadId: ThreadId) {
    const rows = yield* sql<{
      readonly cap: string;
    }>`SELECT cap FROM draft_subagent_caps WHERE thread_id = ${threadId}`.pipe(
      Effect.orElseSucceed(() => []),
    );
    const cap = rows[0]?.cap;
    if (cap === undefined) return null;
    return cap === "off" ? "off" : Number(cap);
  });

  const setDraftCap = Effect.fn("AgentDiscipline.setDraftCap")(function* (
    threadId: ThreadId,
    cap: DraftSubagentCap,
  ) {
    yield* (
      cap === null
        ? sql`DELETE FROM draft_subagent_caps WHERE thread_id = ${threadId}`
        : sql`INSERT INTO draft_subagent_caps (thread_id, cap) VALUES (${threadId}, ${String(cap)})
            ON CONFLICT (thread_id) DO UPDATE SET cap = excluded.cap`
    ).pipe(
      Effect.tapError((cause) =>
        Effect.logWarning("agent-discipline.save-cap-failed", { errorTag: errorTag(cause) }),
      ),
      Effect.mapError(
        () => new AgentDisciplineError({ reason: "Could not save the subagent cap." }),
      ),
    );
  });

  const threadBudget = Effect.fn("AgentDiscipline.threadBudget")(function* (threadId: ThreadId) {
    const settings = yield* settingsNow;
    const records = yield* projections
      .getThreadRecords(threadId, ["subagents"])
      .pipe(Effect.option, Effect.map(Option.getOrUndefined));
    const live = (records?.subagents ?? []).filter((subagent) =>
      isLiveSubagentStatus(subagent.status),
    );
    return {
      settings,
      cap: threadSubagentCap(
        settings,
        withDraftSubagentCap(records?.thread.tags, yield* draftCap(threadId)),
      ),
      native: live.filter((subagent) => subagent.origin === "provider_native").length,
      delegated: live.filter((subagent) => subagent.origin === "app_owned").length,
      reviewRounds: threadReviewRounds(records?.thread.pullRequests),
    } satisfies ThreadBudget;
  });

  const delegationRefusal: AgentDiscipline["Service"]["delegationRefusal"] = Effect.fn(
    "AgentDiscipline.delegationRefusal",
  )(function* (input) {
    const budget = yield* threadBudget(input.threadId);
    return budgetRefusal({
      cap: budget.cap,
      running: budget.native + budget.delegated,
      prompt: input.task,
      tool: "delegate_task",
    });
  });

  const claudeHooks: AgentDiscipline["Service"]["claudeHooks"] = (threadId) => {
    // Started subagents, plus admitted calls (by tool use id) that have not started one yet.
    let started = 0;
    const reserved = new Set<string>();
    const release = (toolUseId: string) => reserved.delete(toolUseId);
    const preToolUse: HookCallback = (input) =>
      runPromise(
        Effect.gen(function* () {
          if (input.hook_event_name !== "PreToolUse") return {};
          const budget = yield* threadBudget(threadId);
          const toolInput = input.tool_input as { readonly prompt?: unknown } | undefined;
          // Decided after the last await, so parallel Agent calls each see the ones before them.
          const refusal = budgetRefusal({
            cap: budget.cap,
            running: started + reserved.size + budget.delegated,
            prompt: typeof toolInput?.prompt === "string" ? toolInput.prompt : undefined,
            tool: input.tool_name,
          });
          if (refusal !== undefined) {
            return {
              hookSpecificOutput: {
                hookEventName: "PreToolUse" as const,
                permissionDecision: "deny" as const,
                permissionDecisionReason: refusal,
              },
            };
          }
          reserved.add(input.tool_use_id);
          return {};
        }),
      );
    // shortcut: a start does not name its tool use, so it takes the oldest reservation; a parallel
    // call denied after a later one started stays counted until that later call ends.
    const subagentStart: HookCallback = () => {
      const [oldest] = reserved;
      if (oldest !== undefined) release(oldest);
      started += 1;
      return Promise.resolve({});
    };
    const subagentStop: HookCallback = () => {
      started = Math.max(0, started - 1);
      return Promise.resolve({});
    };
    // A call that ends with its reservation unused was denied or failed before a subagent started.
    const launchEnded: HookCallback = (input) => {
      if (input.hook_event_name === "PostToolBatch") {
        for (const call of input.tool_calls) release(call.tool_use_id);
      } else if (
        input.hook_event_name === "PostToolUseFailure" ||
        input.hook_event_name === "PermissionDenied"
      ) {
        release(input.tool_use_id);
      }
      return Promise.resolve({});
    };
    return {
      PreToolUse: [{ matcher: CLAUDE_SUBAGENT_TOOLS, hooks: [preToolUse] }],
      PostToolUseFailure: [{ matcher: CLAUDE_SUBAGENT_TOOLS, hooks: [launchEnded] }],
      PermissionDenied: [{ matcher: CLAUDE_SUBAGENT_TOOLS, hooks: [launchEnded] }],
      PostToolBatch: [{ hooks: [launchEnded] }],
      SubagentStart: [{ hooks: [subagentStart] }],
      SubagentStop: [{ hooks: [subagentStop] }],
    };
  };

  const guidance: AgentDiscipline["Service"]["guidance"] = Effect.fn("AgentDiscipline.guidance")(
    function* (input) {
      if (input.driver === undefined || !GUIDED_DRIVERS.has(input.driver)) return [];
      const budget = yield* threadBudget(input.threadId);
      if (!budget.settings.enabled) return [];
      return guidanceEntries({
        settings: budget.settings,
        cap: budget.cap,
        running: budget.native + budget.delegated,
        reviewRounds: budget.reviewRounds,
      });
    },
  );

  return AgentDiscipline.of({
    threadBudget,
    delegationRefusal,
    claudeHooks,
    reviewRoundCap: settingsNow.pipe(
      Effect.map((settings) => (settings.enabled ? settings.reviewRoundCap : null)),
    ),
    guidance,
    draftCap,
    setDraftCap,
  });
});

export const layer = Layer.effect(AgentDiscipline, make);
