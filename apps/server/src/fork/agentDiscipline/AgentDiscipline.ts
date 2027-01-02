import type { HookCallback, HookCallbackMatcher, HookEvent } from "@anthropic-ai/claude-agent-sdk";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  AgentDisciplineError,
  type AgentDisciplineSettings,
  DEFAULT_AGENT_DISCIPLINE,
  type DraftSubagentCap,
  isLiveSubagentStatus,
  liveSubagentWorkerKey,
  threadReviewRounds,
  threadSubagentCap,
  withDraftSubagentCap,
} from "@t3tools/contracts/fork";
import type { OrchestrationV2Subagent } from "@t3tools/contracts/orchestrationV2";
import type { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import { errorTag } from "@t3tools/shared/errorTag";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";

import * as ProjectionStore from "../../orchestration-v2/ProjectionStore.ts";
import * as ServerSettings from "../../serverSettings.ts";
import { budgetRefusal, GUIDED_DRIVERS, guidanceEntries } from "./logic.ts";

export interface ThreadBudget {
  readonly settings: AgentDisciplineSettings;
  readonly cap: number | null;
  /** Live subagents active on this thread, by where they came from. */
  readonly native: number;
  readonly delegated: number;
  readonly reviewRounds: number;
}

export type DelegationSlotResult =
  | { readonly admitted: true; readonly release: Effect.Effect<void> }
  | { readonly admitted: false; readonly refusal: string };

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
     * Atomically checks the thread's active subagent budget under a per-thread lock and reserves
     * one in-flight slot until `release` runs (idempotent). Prevents parallel oversubscription.
     */
    readonly acquireDelegationSlot: (input: {
      readonly threadId: ThreadId;
      readonly task: string;
    }) => Effect.Effect<DelegationSlotResult>;
    /**
     * Idempotently marks a subagent or delegated task as settled so capacity recovers immediately
     * even before async parent projection updates finish or when `SubagentStop` does not fire.
     */
    readonly noteSubagentSettled: (threadId: ThreadId, subagentId: string) => void;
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
const MAX_TRACKED_THREADS = 500;

interface ClaudeQueryTracker {
  readonly reserved: Set<string>;
  readonly activeByAgentId: Set<string>;
  unkeyedActive: number;
}

const make = Effect.gen(function* () {
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const sql = yield* SqlClient.SqlClient;
  const runPromise = Effect.runPromiseWith(yield* Effect.context<never>());

  // Per-thread serialization for atomic check-and-reserve across both delegate_task and claudeHooks.
  const threadLocks = new Map<ThreadId, Semaphore.Semaphore>();
  const delegatedReservations = new Map<ThreadId, Set<string>>();
  // At most one live Claude query per thread; opening a new query replaces any dead prior tracker.
  const claudeTrackers = new Map<ThreadId, ClaudeQueryTracker>();
  const settledOverrides = new Map<ThreadId, Set<string>>();
  let nextReservationSeq = 0;

  const threadLock = (threadId: ThreadId): Semaphore.Semaphore => {
    let lock = threadLocks.get(threadId);
    if (lock === undefined) {
      if (threadLocks.size >= MAX_TRACKED_THREADS) {
        threadLocks.delete(threadLocks.keys().next().value!);
      }
      lock = Semaphore.makeUnsafe(1);
      threadLocks.set(threadId, lock);
    }
    return lock;
  };

  const countDelegatedReservations = (threadId: ThreadId): number =>
    delegatedReservations.get(threadId)?.size ?? 0;

  const noteSubagentSettled: AgentDiscipline["Service"]["noteSubagentSettled"] = (
    threadId,
    subagentId,
  ) => {
    let settled = settledOverrides.get(threadId);
    if (settled === undefined) {
      if (settledOverrides.size >= MAX_TRACKED_THREADS) {
        settledOverrides.delete(settledOverrides.keys().next().value!);
      }
      settled = new Set();
      settledOverrides.set(threadId, settled);
    }
    settled.add(subagentId);
    claudeTrackers.get(threadId)?.activeByAgentId.delete(subagentId);
  };

  const reconcileClaudeTrackers = (
    threadId: ThreadId,
    allSubagents: ReadonlyArray<OrchestrationV2Subagent>,
  ): { readonly active: number; readonly reserved: number } => {
    const tracker = claudeTrackers.get(threadId);
    if (tracker === undefined) return { active: 0, reserved: 0 };

    const settledIds = new Set<string>(settledOverrides.get(threadId));
    for (const subagent of allSubagents) {
      if (subagent.origin === "provider_native" && !isLiveSubagentStatus(subagent.status)) {
        settledIds.add(subagent.id);
        const nativeId = subagent.nativeTaskRef?.nativeId;
        if (nativeId !== undefined && nativeId !== null) settledIds.add(nativeId);
      }
    }

    for (const agentId of tracker.activeByAgentId) {
      if (settledIds.has(agentId)) tracker.activeByAgentId.delete(agentId);
    }
    return {
      active: tracker.activeByAgentId.size + tracker.unkeyedActive,
      reserved: tracker.reserved.size,
    };
  };

  /**
   * Checks local delegated child threads directly in SQLite so capacity recovers immediately once
   * a child run finishes or its thread is deleted, without waiting for async parent finalization.
   */
  const filterTrulyLiveDelegated = Effect.fn("AgentDiscipline.filterTrulyLiveDelegated")(function* (
    threadId: ThreadId,
    liveAppOwned: ReadonlyArray<OrchestrationV2Subagent>,
  ) {
    if (liveAppOwned.length === 0) return 0;
    const settled = settledOverrides.get(threadId);
    const candidates = liveAppOwned.filter(
      (subagent) =>
        !(settled?.has(subagent.id) ?? false) &&
        !(subagent.childThreadId !== null && (settled?.has(subagent.childThreadId) ?? false)),
    );
    if (candidates.length === 0) return 0;

    const childIds = [
      ...new Set(
        candidates
          .map((subagent) => subagent.childThreadId)
          .filter((id): id is ThreadId => id !== null),
      ),
    ];

    const inactiveChildren = new Set<string>();
    if (childIds.length > 0) {
      const dbHasThreads = yield* sql<{ readonly present: number }>`
        SELECT 1 AS present FROM orchestration_v2_projection_threads LIMIT 1`.pipe(
        Effect.map((rows) => rows.length > 0),
        Effect.orElseSucceed(() => false),
      );
      if (dbHasThreads) {
        const childRows = yield* sql<{
          readonly thread_id: string;
          readonly deleted_at: string | null;
          readonly has_active_run: number;
          readonly has_any_run: number;
        }>`
          SELECT t.thread_id,
                 t.deleted_at,
                 EXISTS (
                   SELECT 1 FROM orchestration_v2_projection_runs r
                   WHERE r.thread_id = t.thread_id
                     AND r.status IN ('queued', 'preparing', 'starting', 'running', 'waiting')
                     AND (
                       r.status <> 'queued'
                       OR COALESCE(json_extract(r.payload_json, '$.queueHeld'), 0) = 0
                     )
                 ) AS has_active_run,
                 EXISTS (
                   SELECT 1 FROM orchestration_v2_projection_runs r
                   WHERE r.thread_id = t.thread_id
                 ) AS has_any_run
          FROM orchestration_v2_projection_threads t
          WHERE ${sql.in("t.thread_id", childIds)}`.pipe(Effect.orElseSucceed(() => undefined));
        if (childRows !== undefined) {
          const foundById = new Map(childRows.map((row) => [row.thread_id, row]));
          for (const childId of childIds) {
            const row = foundById.get(childId);
            if (row === undefined || row.deleted_at !== null) {
              inactiveChildren.add(childId);
            } else if (row.has_any_run === 1 && row.has_active_run === 0) {
              inactiveChildren.add(childId);
            }
          }
        }
      }
    }

    const activeWorkers = new Set<string>();
    for (const subagent of candidates) {
      if (subagent.childThreadId !== null && inactiveChildren.has(subagent.childThreadId)) {
        continue;
      }
      activeWorkers.add(liveSubagentWorkerKey(subagent));
    }
    return activeWorkers.size;
  });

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
    const tracker = claudeTrackers.get(threadId);
    const needsTerminalNativeIds = tracker !== undefined && tracker.activeByAgentId.size > 0;
    const records = yield* projections
      .getThreadRecords(
        threadId,
        ["subagents"],
        needsTerminalNativeIds ? undefined : { omitSettledSubagents: true },
      )
      .pipe(Effect.option, Effect.map(Option.getOrUndefined));
    const allSubagents = records?.subagents ?? [];
    const settled = settledOverrides.get(threadId);
    // Prune settledOverrides once the projection itself has caught up to non-live status.
    if (settled !== undefined && settled.size > 0) {
      const stillLiveInProjection = new Set<string>(
        allSubagents
          .filter((subagent) => isLiveSubagentStatus(subagent.status))
          .flatMap((subagent) =>
            subagent.childThreadId === null ? [subagent.id] : [subagent.id, subagent.childThreadId],
          ),
      );
      for (const id of settled) {
        if (!stillLiveInProjection.has(id)) settled.delete(id);
      }
      if (settled.size === 0) settledOverrides.delete(threadId);
    }

    const live = allSubagents.filter(
      (subagent) => isLiveSubagentStatus(subagent.status) && !(settled?.has(subagent.id) ?? false),
    );
    const projectionNative = live.filter(
      (subagent) => subagent.origin === "provider_native",
    ).length;
    const trackerCounts = reconcileClaudeTrackers(threadId, allSubagents);
    const liveNative = Math.max(projectionNative, trackerCounts.active) + trackerCounts.reserved;
    const liveDelegated =
      (yield* filterTrulyLiveDelegated(
        threadId,
        live.filter((subagent) => subagent.origin === "app_owned"),
      )) + countDelegatedReservations(threadId);

    return {
      settings,
      cap: threadSubagentCap(
        settings,
        withDraftSubagentCap(records?.thread.tags, yield* draftCap(threadId)),
      ),
      native: liveNative,
      delegated: liveDelegated,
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

  const acquireDelegationSlot: AgentDiscipline["Service"]["acquireDelegationSlot"] = Effect.fn(
    "AgentDiscipline.acquireDelegationSlot",
  )(function* (input) {
    return yield* threadLock(input.threadId).withPermits(1)(
      Effect.gen(function* () {
        const budget = yield* threadBudget(input.threadId);
        const refusal = budgetRefusal({
          cap: budget.cap,
          running: budget.native + budget.delegated,
          prompt: input.task,
          tool: "delegate_task",
        });
        if (refusal !== undefined) {
          return { admitted: false, refusal } satisfies DelegationSlotResult;
        }
        const reservationId = `res-${++nextReservationSeq}`;
        let reservations = delegatedReservations.get(input.threadId);
        if (reservations === undefined) {
          reservations = new Set();
          delegatedReservations.set(input.threadId, reservations);
        }
        reservations.add(reservationId);
        let released = false;
        const release = Effect.sync(() => {
          if (released) return;
          released = true;
          const current = delegatedReservations.get(input.threadId);
          if (current === undefined) return;
          current.delete(reservationId);
          if (current.size === 0) delegatedReservations.delete(input.threadId);
        });
        return { admitted: true, release } satisfies DelegationSlotResult;
      }),
    );
  });

  const claudeHooks: AgentDiscipline["Service"]["claudeHooks"] = (threadId) => {
    const tracker: ClaudeQueryTracker = {
      reserved: new Set<string>(),
      activeByAgentId: new Set<string>(),
      unkeyedActive: 0,
    };
    if (!claudeTrackers.has(threadId) && claudeTrackers.size >= MAX_TRACKED_THREADS) {
      claudeTrackers.delete(claudeTrackers.keys().next().value!);
    }
    // Replacing any previous tracker ensures a restarted Claude query never inherits dead slots.
    claudeTrackers.set(threadId, tracker);

    const release = (toolUseId: string | undefined) => {
      if (toolUseId !== undefined) tracker.reserved.delete(toolUseId);
    };

    const preToolUse: HookCallback = (input) =>
      runPromise(
        threadLock(threadId).withPermits(1)(
          Effect.gen(function* () {
            if (input.hook_event_name !== "PreToolUse") return {};
            const budget = yield* threadBudget(threadId);
            const toolInput = input.tool_input as { readonly prompt?: unknown } | undefined;
            const refusal = budgetRefusal({
              cap: budget.cap,
              running: budget.native + budget.delegated,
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
            tracker.reserved.add(input.tool_use_id);
            return {};
          }),
        ),
      );

    const subagentStart: HookCallback = (input) => {
      const [oldest] = tracker.reserved;
      if (oldest !== undefined) release(oldest);
      const agentId = (input as { readonly agent_id?: unknown }).agent_id;
      if (typeof agentId === "string" && agentId.length > 0) {
        settledOverrides.get(threadId)?.delete(agentId);
        tracker.activeByAgentId.add(agentId);
      } else {
        tracker.unkeyedActive += 1;
      }
      return Promise.resolve({});
    };

    const subagentStop: HookCallback = (input) => {
      const agentId = (input as { readonly agent_id?: unknown }).agent_id;
      if (typeof agentId === "string" && agentId.length > 0) {
        tracker.activeByAgentId.delete(agentId);
      } else {
        tracker.unkeyedActive = Math.max(0, tracker.unkeyedActive - 1);
      }
      return Promise.resolve({});
    };

    const launchEnded: HookCallback = (input) => {
      if (input.hook_event_name === "PostToolBatch") {
        for (const call of input.tool_calls) release(call.tool_use_id);
      } else if (
        input.hook_event_name === "PostToolUse" ||
        input.hook_event_name === "PostToolUseFailure" ||
        input.hook_event_name === "PermissionDenied"
      ) {
        release(input.tool_use_id);
      }
      return Promise.resolve({});
    };

    const sessionEnd: HookCallback = () => {
      if (claudeTrackers.get(threadId) === tracker) claudeTrackers.delete(threadId);
      return Promise.resolve({});
    };

    return {
      PreToolUse: [{ matcher: CLAUDE_SUBAGENT_TOOLS, hooks: [preToolUse] }],
      PostToolUse: [{ matcher: CLAUDE_SUBAGENT_TOOLS, hooks: [launchEnded] }],
      PostToolUseFailure: [{ matcher: CLAUDE_SUBAGENT_TOOLS, hooks: [launchEnded] }],
      PermissionDenied: [{ matcher: CLAUDE_SUBAGENT_TOOLS, hooks: [launchEnded] }],
      PostToolBatch: [{ hooks: [launchEnded] }],
      SubagentStart: [{ hooks: [subagentStart] }],
      SubagentStop: [{ hooks: [subagentStop] }],
      SessionEnd: [{ hooks: [sessionEnd] }],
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
    acquireDelegationSlot,
    noteSubagentSettled,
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
