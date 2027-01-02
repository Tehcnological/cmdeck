// Ported from Podium@1c70915 apps/server/src/modules/messages/brakes.ts and
// packages/commands/src/mail/ceiling.ts, Jean@aeee6b5 jean-core/src/chat/delegation.rs and
// KiroCrew@b75544f0 .../session_control_parts/target_authorization.py (all Apache-2.0); changes
// are listed in third-party-licenses.config.json.
import type { RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { type AgentBrakesSettings, DEFAULT_AGENT_BRAKES } from "@t3tools/contracts/fork";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import type { McpInvocationScope } from "../../mcp/McpInvocationContext.ts";
import * as ThreadManagement from "../../orchestration-v2/ThreadManagementService.ts";
import * as ServerSettings from "../../serverSettings.ts";
import * as AuditLog from "../audit/AuditLog.ts";
import * as MemoryStore from "../memory/MemoryStore.ts";
import {
  type BrakeAction,
  type BrakeRefusalReason,
  type DelegationDedupInput,
  findDuplicateActiveSubagent,
  MAX_COOLDOWN_WAIT_MS,
  MAX_EDGE_REPEATS,
  nextDelegationDepth,
  normalizeTaskPrompt,
  refusalMessage,
  resolveCandidates,
  utcDay,
} from "./logic.ts";

/** Who is asking: a thread here, an agent in a linked environment, or an outside MCP client. */
export type BrakeSender =
  | { readonly kind: "thread"; readonly threadId: ThreadId }
  | { readonly kind: "linked"; readonly key: string; readonly hop: number }
  | { readonly kind: "client"; readonly key: string };

export interface AdmitInput {
  /** `message` wakes or steers an existing thread, `spawn` starts new ones, `schedule` plans runs. */
  readonly action: BrakeAction;
  /** The tool or caller asking, for the audit log. */
  readonly operation: string;
  readonly sender: BrakeSender;
  /** Threads the address may mean; more than one is ambiguous. Omitted when the target is elsewhere. */
  readonly targets?: ReadonlyArray<ThreadId>;
  /** Remote target identifier (`linked:<env>/<thread>`) for cross-environment cycle tracking. */
  readonly remoteTarget?: string | undefined;
  /** Active delegation fingerprint to prevent duplicate live workers for the same task & target. */
  readonly dedup?: DelegationDedupInput | undefined;
  /** The address as the caller wrote it, for an ambiguity refusal. Defaults to the first target. */
  readonly address?: string;
  /** A retry of work already accepted: nothing is charged or refused again. */
  readonly replay?: boolean;
  /** A forwarded spawn's request id: the spawn is charged once, so its retries are not charged again. */
  readonly requestKey?: string;
  /** The refusal for a target the caller may not see, so it reads exactly like a missing one. */
  readonly notFound?: (threadId: ThreadId) => Effect.Effect<never, OrchestratorMcpFailure>;
}

export interface Admission {
  /** The delegation depth the message or new thread runs at; pass it to `recordRun`. */
  readonly hop: number;
  /** The root coordination chain id to carry to the target run; pass it to `recordRun`. */
  readonly chainId: string;
  /** The one thread the address resolved to. */
  readonly target: ThreadId | undefined;
}

export class AgentBrakes extends Context.Service<
  AgentBrakes,
  {
    /** The one gate every agent-to-agent path passes before it acts. Every refusal is audited. */
    readonly admit: (input: AdmitInput) => Effect.Effect<Admission, OrchestratorMcpFailure>;
    /** Refuses if an identical active delegation is already running on the sender thread. */
    readonly assertNoDuplicateDelegation: (input: {
      readonly threadId: ThreadId;
      readonly operation: string;
      readonly dedup: DelegationDedupInput;
    }) => Effect.Effect<void, OrchestratorMcpFailure>;
    /** The run a message or spawn started or joined now carries its depth and chain id. */
    readonly recordRun: (input: {
      readonly threadId: ThreadId;
      readonly runId: RunId;
      readonly hop: number;
      readonly chainId?: string | undefined;
    }) => Effect.Effect<void>;
    /** The delegation depth the sender is at now: its current run's, or 0 when working for its user. */
    readonly hopOf: (sender: BrakeSender) => Effect.Effect<number>;
  }
>()("t3/fork/agentBrakes/AgentBrakes") {}

const RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

class BrakeChargeRefused extends Schema.TaggedError<BrakeChargeRefused>()("BrakeChargeRefused", {
  reason: Schema.Literals([
    "cycle_detected",
    "chain_message_budget",
    "chain_spawn_budget",
    "spawn_budget",
  ]),
}) {}

const defaultNotFound = (threadId: ThreadId) =>
  Effect.fail(
    new OrchestratorMcpFailure({
      code: "thread_not_found",
      message: `Thread ${threadId} was not found.`,
    }),
  );

const senderKey = (sender: BrakeSender) =>
  sender.kind === "thread" ? `thread:${sender.threadId}` : sender.key;

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const audit = yield* AuditLog.AuditLog;
  const memory = Option.getOrUndefined(yield* Effect.serviceOption(MemoryStore.MemoryStore));

  const settingsNow = serverSettings.getSettings.pipe(
    Effect.map((settings) => settings.cmdeck.agentBrakes),
    Effect.orElseSucceed((): AgentBrakesSettings => DEFAULT_AGENT_BRAKES),
  );

  const shellOf = (threadId: ThreadId) =>
    threads.getThreadShell(threadId).pipe(
      Effect.orElseSucceed(() => null),
      Effect.map((shell) => (shell === null || shell.deletedAt !== null ? null : shell)),
    );

  // A mode that cannot be read is taken as the strictest, as MemoryStore does with one it cannot decode.
  const isEphemeral = (threadId: ThreadId) =>
    memory === undefined
      ? Effect.succeed(false)
      : memory.threadMode(threadId).pipe(
          Effect.map((mode) => mode !== "persistent"),
          Effect.orElseSucceed(() => true),
        );

  const hopOfRun = (threadId: ThreadId, runId: RunId) =>
    sql<{ readonly hop: number }>`
      SELECT hop FROM agent_brake_hops WHERE thread_id = ${threadId} AND run_id = ${runId}`.pipe(
      Effect.map((rows) => Number(rows[0]?.hop ?? 0)),
      Effect.orElseSucceed(() => 0),
    );

  const chainOfRun = (threadId: ThreadId, runId: RunId) =>
    sql<{ readonly chain_id: string }>`
      SELECT chain_id FROM agent_brake_run_chains WHERE thread_id = ${threadId} AND run_id = ${runId}`.pipe(
      Effect.map((rows) => rows[0]?.chain_id),
      Effect.orElseSucceed(() => undefined),
    );

  const senderRunId = (threadId: ThreadId) =>
    shellOf(threadId).pipe(
      // A background subagent keeps acting for the run that started it after that run settles.
      Effect.map((shell) => shell?.activeRunId ?? shell?.latestRunId ?? null),
    );

  const hopOf: AgentBrakes["Service"]["hopOf"] = Effect.fn("AgentBrakes.hopOf")(function* (sender) {
    if (sender.kind === "linked") return sender.hop;
    if (sender.kind === "client") return 0;
    const runId = yield* senderRunId(sender.threadId);
    return runId === null ? 0 : yield* hopOfRun(sender.threadId, runId);
  });

  const chainOf = Effect.fn("AgentBrakes.chainOf")(function* (sender: BrakeSender) {
    if (sender.kind !== "thread") return `chain:${sender.key}`;
    const runId = yield* senderRunId(sender.threadId);
    if (runId === null) return `chain:thread:${sender.threadId}:idle`;
    const existing = yield* chainOfRun(sender.threadId, runId);
    return existing ?? `chain:thread:${sender.threadId}:${runId}`;
  });

  const recordRun: AgentBrakes["Service"]["recordRun"] = Effect.fn("AgentBrakes.recordRun")(
    function* (input) {
      const now = yield* Clock.currentTimeMillis;
      yield* sql`INSERT INTO agent_brake_hops (thread_id, run_id, hop, recorded_at)
        VALUES (${input.threadId}, ${input.runId}, ${input.hop}, ${now})
        ON CONFLICT (thread_id, run_id) DO UPDATE SET
          hop = MAX(hop, excluded.hop), recorded_at = excluded.recorded_at`;
      yield* sql`DELETE FROM agent_brake_hops WHERE recorded_at < ${now - RETENTION_MS}`;
      if (input.chainId !== undefined) {
        yield* sql`INSERT INTO agent_brake_run_chains (thread_id, run_id, chain_id, recorded_at)
          VALUES (${input.threadId}, ${input.runId}, ${input.chainId}, ${now})
          ON CONFLICT (thread_id, run_id) DO UPDATE SET recorded_at = excluded.recorded_at`;
        yield* sql`DELETE FROM agent_brake_run_chains WHERE recorded_at < ${now - RETENTION_MS}`;
      }
    },
    Effect.catch((cause) => Effect.logWarning("Could not record an agent hop", { cause })),
  );

  const findDuplicateDelegation = Effect.fn("AgentBrakes.findDuplicateDelegation")(function* (
    threadId: ThreadId,
    dedup: DelegationDedupInput,
  ) {
    const normalized = normalizeTaskPrompt(dedup.task);
    if (normalized === "") return undefined;
    const records = yield* threads
      .getThreadRecords(threadId, ["subagents"])
      .pipe(Effect.catchCause(() => Effect.succeed(null)));
    if (records === null) return undefined;
    const childProjects = new Map<ThreadId, string>();
    if (dedup.projectId !== undefined && dedup.environmentId === undefined) {
      const candidateChildren = records.subagents
        .filter(
          (subagent) =>
            subagent.origin === "app_owned" &&
            subagent.childThreadId !== null &&
            normalizeTaskPrompt(subagent.prompt) === normalized,
        )
        .map((subagent) => subagent.childThreadId!);
      for (const childId of new Set(candidateChildren)) {
        const childShell = yield* shellOf(childId);
        if (childShell !== null) childProjects.set(childId, childShell.projectId);
      }
    }
    return findDuplicateActiveSubagent(records.subagents, dedup, (id) => childProjects.get(id));
  });

  /**
   * Claims the wake in one statement, so two concurrent sends cannot both pass: only a row older
   * than the window is overwritten. Recorded before the send, so a failed send still counts.
   */
  const claimWake = Effect.fn("AgentBrakes.claimWake")(function* (
    sender: string,
    target: ThreadId,
    cooldownMs: number,
  ) {
    const now = yield* Clock.currentTimeMillis;
    const claimed = yield* sql<{ readonly woke_at: number }>`
        INSERT INTO agent_brake_wakes (sender, target, woke_at) VALUES (${sender}, ${target}, ${now})
        ON CONFLICT (sender, target) DO UPDATE SET woke_at = excluded.woke_at
          WHERE woke_at <= excluded.woke_at - ${cooldownMs}
        RETURNING woke_at`;
    if (claimed.length > 0) return 0;
    const [last] = yield* sql<{ readonly woke_at: number }>`
        SELECT woke_at FROM agent_brake_wakes WHERE sender = ${sender} AND target = ${target}`;
    return Math.max(1, Number(last?.woke_at ?? now) + cooldownMs - now);
  });

  const precheckMessage = Effect.fn("AgentBrakes.precheckMessage")(
    function* (
      chainId: string,
      sender: string,
      edgeTarget: string | undefined,
      maxChainMessages: number,
    ): Effect.fn.Return<"ok" | "cycle_detected" | "chain_message_budget", unknown> {
      if (edgeTarget !== undefined) {
        const [edge] = yield* sql<{ readonly edge_count: number }>`
          SELECT edge_count FROM agent_brake_chain_edges
          WHERE chain_id = ${chainId} AND sender = ${sender} AND target = ${edgeTarget}`;
        if (Number(edge?.edge_count ?? 0) >= MAX_EDGE_REPEATS) return "cycle_detected" as const;
      }
      const [chain] = yield* sql<{ readonly message_count: number }>`
        SELECT message_count FROM agent_brake_chains WHERE chain_id = ${chainId}`;
      if (Number(chain?.message_count ?? 0) >= maxChainMessages)
        return "chain_message_budget" as const;
      return "ok" as const;
    },
    Effect.orElseSucceed(() => "ok" as const),
  );

  /**
   * Atomically enforces directed-edge cycle detection and the per-chain cross-thread message
   * budget. Any refusal fails inside the transaction so SQLite rolls back partial counts.
   */
  const chargeMessageTx = Effect.fn("AgentBrakes.chargeMessage")(function* (
    chainId: string,
    sender: string,
    edgeTarget: string | undefined,
    maxChainMessages: number,
  ) {
    const now = yield* Clock.currentTimeMillis;
    if (edgeTarget !== undefined) {
      const edgeClaimed = yield* sql<{ readonly edge_count: number }>`
          INSERT INTO agent_brake_chain_edges (chain_id, sender, target, edge_count, updated_at)
          VALUES (${chainId}, ${sender}, ${edgeTarget}, 1, ${now})
          ON CONFLICT (chain_id, sender, target) DO UPDATE SET
            edge_count = edge_count + 1, updated_at = excluded.updated_at
            WHERE edge_count < ${MAX_EDGE_REPEATS}
          RETURNING edge_count`;
      if (edgeClaimed.length === 0) {
        return yield* new BrakeChargeRefused({ reason: "cycle_detected" });
      }
    }
    const chainClaimed = yield* sql<{ readonly message_count: number }>`
        INSERT INTO agent_brake_chains (chain_id, message_count, spawn_count, updated_at)
        VALUES (${chainId}, 1, 0, ${now})
        ON CONFLICT (chain_id) DO UPDATE SET
          message_count = message_count + 1, updated_at = excluded.updated_at
          WHERE message_count < ${maxChainMessages}
        RETURNING message_count`;
    if (chainClaimed.length === 0) {
      return yield* new BrakeChargeRefused({ reason: "chain_message_budget" });
    }
    if (Number(chainClaimed[0]!.message_count) === 1) {
      yield* sql`DELETE FROM agent_brake_chains WHERE updated_at < ${now - RETENTION_MS}`;
      yield* sql`DELETE FROM agent_brake_chain_edges WHERE updated_at < ${now - RETENTION_MS}`;
    }
  }, sql.withTransaction);

  const chargeMessage = (
    chainId: string,
    sender: string,
    edgeTarget: string | undefined,
    maxChainMessages: number,
  ): Effect.Effect<"ok" | "cycle_detected" | "chain_message_budget"> =>
    chargeMessageTx(chainId, sender, edgeTarget, maxChainMessages).pipe(
      Effect.as("ok" as const),
      Effect.catchTags({
        BrakeChargeRefused: (refused) =>
          Effect.succeed(
            refused.reason === "cycle_detected"
              ? ("cycle_detected" as const)
              : ("chain_message_budget" as const),
          ),
      }),
      Effect.orElseSucceed(() => "ok" as const),
    );

  /**
   * Charges one spawn against both the per-chain budget and the daily environment budget in one
   * transaction. A request key already charged passes free, and any refusal rolls back everything
   * so concurrent retries cannot slip past and refused spawns leak no budget.
   */
  const chargeSpawnTx = Effect.fn("AgentBrakes.chargeSpawn")(function* (
    chainId: string,
    maxChainSpawns: number,
    dailyBudget: number,
    requestKey: string | undefined,
  ) {
    const now = yield* Clock.currentTimeMillis;
    const day = utcDay(now);
    if (requestKey !== undefined) {
      const claimed = yield* sql`
          INSERT INTO agent_brake_forwarded (request_key, charged_at) VALUES (${requestKey}, ${now})
          ON CONFLICT (request_key) DO NOTHING
          RETURNING request_key`;
      if (claimed.length === 0) return;
    }
    const chainCharged = yield* sql<{ readonly spawn_count: number }>`
        INSERT INTO agent_brake_chains (chain_id, message_count, spawn_count, updated_at)
        VALUES (${chainId}, 0, 1, ${now})
        ON CONFLICT (chain_id) DO UPDATE SET
          spawn_count = spawn_count + 1, updated_at = excluded.updated_at
          WHERE spawn_count < ${maxChainSpawns}
        RETURNING spawn_count`;
    if (chainCharged.length === 0) {
      return yield* new BrakeChargeRefused({ reason: "chain_spawn_budget" });
    }
    const charged = yield* sql<{ readonly count: number }>`
        INSERT INTO agent_brake_spawns (day, count) VALUES (${day}, 1)
        ON CONFLICT (day) DO UPDATE SET count = count + 1 WHERE count < ${dailyBudget}
        RETURNING count`;
    if (charged.length === 0) {
      return yield* new BrakeChargeRefused({ reason: "spawn_budget" });
    }
    if (Number(charged[0]!.count) === 1) {
      yield* sql`DELETE FROM agent_brake_spawns WHERE day <> ${day}`;
      yield* sql`DELETE FROM agent_brake_forwarded WHERE charged_at < ${now - RETENTION_MS}`;
      yield* sql`DELETE FROM agent_brake_chains WHERE updated_at < ${now - RETENTION_MS}`;
    }
  }, sql.withTransaction);

  const chargeSpawn = (
    chainId: string,
    maxChainSpawns: number,
    dailyBudget: number,
    requestKey: string | undefined,
  ): Effect.Effect<"ok" | "chain_spawn_budget" | "spawn_budget"> =>
    chargeSpawnTx(chainId, maxChainSpawns, dailyBudget, requestKey).pipe(
      Effect.as("ok" as const),
      Effect.catchTags({
        BrakeChargeRefused: (refused) =>
          Effect.succeed(
            refused.reason === "chain_spawn_budget"
              ? ("chain_spawn_budget" as const)
              : ("spawn_budget" as const),
          ),
      }),
      Effect.orElseSucceed(() => "ok" as const),
    );

  const assertNoDuplicateDelegation: AgentBrakes["Service"]["assertNoDuplicateDelegation"] =
    Effect.fn("AgentBrakes.assertNoDuplicateDelegation")(function* (input) {
      const duplicate = yield* findDuplicateDelegation(input.threadId, input.dedup);
      if (duplicate === undefined) return;
      return yield* audit
        .append({
          kind: "agent_brakes.refused",
          actor: `thread:${input.threadId}`,
          subject: duplicate,
          detail: {
            operation: input.operation,
            action: "spawn",
            reason: "duplicate_delegation" satisfies BrakeRefusalReason,
          },
        })
        .pipe(
          Effect.andThen(
            Effect.fail(
              new OrchestratorMcpFailure({
                code: "capability_denied",
                message: refusalMessage.duplicate_delegation(duplicate),
              }),
            ),
          ),
        );
    });

  const admit: AgentBrakes["Service"]["admit"] = Effect.fn("AgentBrakes.admit")(function* (input) {
    const settings = yield* settingsNow;
    const sender = senderKey(input.sender);
    // Kiro's deny factory: every refusal is written once, where it is made.
    const refuse = (
      reason: BrakeRefusalReason,
      subject: string | undefined,
      failure: Effect.Effect<never, OrchestratorMcpFailure>,
    ) =>
      audit
        .append({
          kind: "agent_brakes.refused",
          actor: sender,
          subject: subject ?? null,
          detail: { operation: input.operation, action: input.action, reason },
        })
        .pipe(Effect.andThen(failure));
    const deny = (
      reason: BrakeRefusalReason,
      subject: string | undefined,
      code: OrchestratorMcpFailure["code"],
      message: string,
    ) => refuse(reason, subject, Effect.fail(new OrchestratorMcpFailure({ code, message })));

    const senderThread = input.sender.kind === "thread" ? input.sender.threadId : undefined;
    const notFound = input.notFound ?? defaultNotFound;

    // The caller's own refusals come first, so a refused caller learns nothing about its target.
    // No targets means the thread is in another environment, never the caller.
    if (
      !input.replay &&
      input.action === "message" &&
      senderThread !== undefined &&
      (input.targets === undefined || input.targets.some((target) => target !== senderThread)) &&
      (yield* isEphemeral(senderThread))
    ) {
      return yield* deny(
        "ephemeral_caller",
        input.targets?.[0],
        "capability_denied",
        refusalMessage.ephemeral_caller(),
      );
    }

    let target: OrchestrationV2ThreadShell | undefined;
    if (input.targets !== undefined) {
      const found = yield* Effect.forEach(input.targets, shellOf);
      const resolved = resolveCandidates(found.filter((shell) => shell !== null));
      const address = input.address ?? input.targets[0] ?? "";
      if (resolved.kind === "ambiguous") {
        return yield* deny(
          "ambiguous_target",
          address,
          "invalid_request",
          refusalMessage.ambiguous_target(address, new Set(input.targets).size),
        );
      }
      // Missing threads are the callers' own refusal; this one is only reached by a router.
      if (resolved.kind === "none") return yield* notFound(input.targets[0]!);
      target = resolved.thread;
      const self = target.id === senderThread;
      if (self && input.action === "message") {
        return yield* deny(
          "self_target",
          target.id,
          "invalid_request",
          refusalMessage.self_target(),
        );
      }
      // Podium's human ceiling: what the user cannot see refuses exactly as a missing thread.
      if (
        !self &&
        !input.replay &&
        (target.lineage.sideChat === true || (yield* isEphemeral(target.id)))
      ) {
        return yield* refuse("not_visible", target.id, notFound(target.id));
      }
    }

    const senderDepth = yield* hopOf(input.sender);
    const hop = nextDelegationDepth(senderDepth, input.action);
    const chainId = yield* chainOf(input.sender);
    if (input.replay || input.action === "schedule") return { hop, chainId, target: target?.id };

    if (input.action === "spawn") {
      if (hop > settings.maxHops) {
        return yield* deny(
          "hop_limit",
          target?.id,
          "capability_denied",
          refusalMessage.hop_limit(hop, settings.maxHops),
        );
      }
      if (senderThread !== undefined && input.dedup !== undefined) {
        const duplicate = yield* findDuplicateDelegation(senderThread, input.dedup);
        if (duplicate !== undefined) {
          return yield* deny(
            "duplicate_delegation",
            duplicate,
            "capability_denied",
            refusalMessage.duplicate_delegation(duplicate),
          );
        }
      }
      const spawnCharge = yield* chargeSpawn(
        chainId,
        settings.maxChainSpawns,
        settings.dailySpawnBudget,
        input.requestKey,
      );
      if (spawnCharge === "chain_spawn_budget") {
        return yield* deny(
          "chain_spawn_budget",
          undefined,
          "capability_denied",
          refusalMessage.chain_spawn_budget(settings.maxChainSpawns),
        );
      }
      if (spawnCharge === "spawn_budget") {
        return yield* deny(
          "spawn_budget",
          undefined,
          "capability_denied",
          refusalMessage.spawn_budget(settings.dailySpawnBudget),
        );
      }
      return { hop, chainId, target: target?.id };
    }

    // Cross-thread coordination messaging (`action === "message"`): bounded by directed-edge cycle
    // detection, per-chain message budget, and wake cooldown without consuming delegation depth.
    // Pre-check before waiting on cooldown so doomed loops refuse immediately; charge atomically
    // after cooldown passes so a wake_cooldown refusal never leaks message or edge counts.
    const edgeTarget = target !== undefined ? `thread:${target.id}` : input.remoteTarget;
    const precheck = yield* precheckMessage(chainId, sender, edgeTarget, settings.maxChainMessages);
    if (precheck === "cycle_detected") {
      return yield* deny(
        "cycle_detected",
        target?.id ?? input.remoteTarget,
        "capability_denied",
        refusalMessage.cycle_detected(
          target?.id ?? input.remoteTarget ?? "target",
          MAX_EDGE_REPEATS,
        ),
      );
    }
    if (precheck === "chain_message_budget") {
      return yield* deny(
        "chain_message_budget",
        target?.id ?? input.remoteTarget,
        "capability_denied",
        refusalMessage.chain_message_budget(settings.maxChainMessages),
      );
    }

    const cooldownMs = settings.wakeCooldownSeconds * 1000;
    // Only a wake counts: a send to a running turn steers or queues and starts nothing.
    if (target !== undefined && target.activeRunId === null) {
      if (cooldownMs > 0) {
        let wait = yield* claimWake(sender, target.id, cooldownMs).pipe(
          Effect.orElseSucceed(() => 0),
        );
        if (wait > 0 && wait <= MAX_COOLDOWN_WAIT_MS) {
          yield* Effect.sleep(wait);
          wait = yield* claimWake(sender, target.id, cooldownMs).pipe(
            Effect.orElseSucceed(() => 0),
          );
        }
        if (wait > 0) {
          return yield* deny(
            "wake_cooldown",
            target.id,
            "capability_denied",
            refusalMessage.wake_cooldown(target.id, settings.wakeCooldownSeconds, wait),
          );
        }
      }
    }

    const messageCharge = yield* chargeMessage(
      chainId,
      sender,
      edgeTarget,
      settings.maxChainMessages,
    );
    if (messageCharge === "cycle_detected") {
      return yield* deny(
        "cycle_detected",
        target?.id ?? input.remoteTarget,
        "capability_denied",
        refusalMessage.cycle_detected(
          target?.id ?? input.remoteTarget ?? "target",
          MAX_EDGE_REPEATS,
        ),
      );
    }
    if (messageCharge === "chain_message_budget") {
      return yield* deny(
        "chain_message_budget",
        target?.id ?? input.remoteTarget,
        "capability_denied",
        refusalMessage.chain_message_budget(settings.maxChainMessages),
      );
    }

    return { hop, chainId, target: target?.id };
  });

  return AgentBrakes.of({ admit, assertNoDuplicateDelegation, recordRun, hopOf });
});

/** Shares the server's one audit log instance by layer memoization, as CheckScripts does. */
export const layer = Layer.effect(AgentBrakes, make).pipe(Layer.provide(AuditLog.layerService));

const inert: AgentBrakes["Service"] = {
  admit: (input) =>
    Effect.succeed({
      hop: nextDelegationDepth(input.sender.kind === "linked" ? input.sender.hop : 0, input.action),
      chainId: `chain:${senderKey(input.sender)}`,
      target: input.targets?.[0],
    }),
  assertNoDuplicateDelegation: () => Effect.void,
  recordRun: () => Effect.void,
  hopOf: () => Effect.succeed(0),
};

/** The brakes when this process runs them, and a pass-through otherwise (tests, the CLI). */
export const lookup = Effect.serviceOption(AgentBrakes).pipe(
  Effect.map(Option.getOrElse(() => inert)),
);

export const admit = (input: AdmitInput) => Effect.flatMap(lookup, (brakes) => brakes.admit(input));

export const recordRun = (input: Parameters<AgentBrakes["Service"]["recordRun"]>[0]) =>
  Effect.flatMap(lookup, (brakes) => brakes.recordRun(input));

/** Who an MCP request acts for, as the brakes key it. */
export const senderOf = (scope: McpInvocationScope): BrakeSender => {
  if (scope.thread !== undefined) return { kind: "thread", threadId: scope.thread.threadId };
  const client = scope.client;
  if (client?.linked === true) {
    const from = client.senderThread;
    return {
      kind: "linked",
      key:
        from === undefined
          ? `link:${client.sessionId}`
          : `linked:${from.environmentId}/${from.threadId}`,
      hop: client.agentHop ?? 0,
    };
  }
  return { kind: "client", key: `client:${client?.sessionId ?? "unknown"}` };
};

/** The forwarded tools that reach another environment's threads, by what they do there. */
const FORWARDED_ACTIONS: Readonly<Record<string, BrakeAction>> = {
  t3_thread_send: "message",
  t3_thread_launch: "spawn",
};

/**
 * Before a call goes to a linked environment: a message or launch is held to the caller's side
 * of the brakes here (its own mode, its delegation depth, its chain budgets, this environment's
 * spawn budget), and the caller's delegation depth is returned for `T3-Agent-Hop`. The other
 * environment judges its own target.
 */
export const beforeForwarding = Effect.fn("AgentBrakes.beforeForwarding")(function* (
  scope: McpInvocationScope,
  tool: string,
  environmentId?: string,
  clientRequestId?: unknown,
  targetThreadId?: string,
) {
  const brakes = yield* lookup;
  const sender = senderOf(scope);
  const action = FORWARDED_ACTIONS[tool];
  if (action === undefined) return yield* brakes.hopOf(sender);
  const { hop } = yield* brakes.admit({
    action,
    operation: `${tool} (linked environment)`,
    sender,
    ...(action === "message" && environmentId !== undefined && targetThreadId !== undefined
      ? { remoteTarget: `linked:${environmentId}/${targetThreadId}` }
      : {}),
    // The other environment replays a retry from its receipt, so this side must not refuse it.
    ...(typeof clientRequestId === "string"
      ? { requestKey: `${environmentId}:${tool}:${clientRequestId}` }
      : {}),
  });
  return action === "spawn" ? hop - 1 : hop;
});
