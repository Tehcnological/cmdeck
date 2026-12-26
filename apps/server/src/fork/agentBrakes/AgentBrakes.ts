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
import * as SqlClient from "effect/sql/SqlClient";

import type { McpInvocationScope } from "../../mcp/McpInvocationContext.ts";
import * as ThreadManagement from "../../orchestration-v2/ThreadManagementService.ts";
import * as ServerSettings from "../../serverSettings.ts";
import * as AuditLog from "../audit/AuditLog.ts";
import * as MemoryStore from "../memory/MemoryStore.ts";
import {
  type BrakeAction,
  type BrakeRefusalReason,
  MAX_COOLDOWN_WAIT_MS,
  nextHop,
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
  /** The hop the message or new thread runs at; pass it to `recordRun`. */
  readonly hop: number;
  /** The one thread the address resolved to. */
  readonly target: ThreadId | undefined;
}

export class AgentBrakes extends Context.Service<
  AgentBrakes,
  {
    /** The one gate every agent-to-agent path passes before it acts. Every refusal is audited. */
    readonly admit: (input: AdmitInput) => Effect.Effect<Admission, OrchestratorMcpFailure>;
    /** The run a message or spawn started or joined now carries its hop. */
    readonly recordRun: (input: {
      readonly threadId: ThreadId;
      readonly runId: RunId;
      readonly hop: number;
    }) => Effect.Effect<void>;
    /** The hop the sender is at now: its current run's, or 0 when it works for its user. */
    readonly hopOf: (sender: BrakeSender) => Effect.Effect<number>;
  }
>()("t3/fork/agentBrakes/AgentBrakes") {}

const RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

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

  const hopOf: AgentBrakes["Service"]["hopOf"] = Effect.fn("AgentBrakes.hopOf")(function* (sender) {
    if (sender.kind === "linked") return sender.hop;
    if (sender.kind === "client") return 0;
    const shell = yield* shellOf(sender.threadId);
    // A background subagent keeps acting for the run that started it after that run settles.
    const runId = shell?.activeRunId ?? shell?.latestRunId ?? null;
    return runId === null ? 0 : yield* hopOfRun(sender.threadId, runId);
  });

  const recordRun: AgentBrakes["Service"]["recordRun"] = Effect.fn("AgentBrakes.recordRun")(
    function* (input) {
      const now = yield* Clock.currentTimeMillis;
      yield* sql`INSERT INTO agent_brake_hops (thread_id, run_id, hop, recorded_at)
        VALUES (${input.threadId}, ${input.runId}, ${input.hop}, ${now})
        ON CONFLICT (thread_id, run_id) DO UPDATE SET
          hop = MAX(hop, excluded.hop), recorded_at = excluded.recorded_at`;
      yield* sql`DELETE FROM agent_brake_hops WHERE recorded_at < ${now - RETENTION_MS}`;
    },
    Effect.catch((cause) => Effect.logWarning("Could not record an agent hop", { cause })),
  );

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

  /**
   * Charges one spawn; none is charged past the budget. A request key already charged passes
   * free, and one refused is forgotten, all in one transaction so concurrent retries cannot slip past.
   */
  const chargeSpawn = Effect.fn("AgentBrakes.chargeSpawn")(function* (
    budget: number,
    requestKey: string | undefined,
  ) {
    const now = yield* Clock.currentTimeMillis;
    const day = utcDay(now);
    if (requestKey !== undefined) {
      const claimed = yield* sql`
          INSERT INTO agent_brake_forwarded (request_key, charged_at) VALUES (${requestKey}, ${now})
          ON CONFLICT (request_key) DO NOTHING
          RETURNING request_key`;
      if (claimed.length === 0) return true;
    }
    const charged = yield* sql<{ readonly count: number }>`
        INSERT INTO agent_brake_spawns (day, count) VALUES (${day}, 1)
        ON CONFLICT (day) DO UPDATE SET count = count + 1 WHERE count < ${budget}
        RETURNING count`;
    if (charged.length === 0) {
      if (requestKey !== undefined)
        yield* sql`DELETE FROM agent_brake_forwarded WHERE request_key = ${requestKey}`;
      return false;
    }
    if (Number(charged[0]!.count) === 1) {
      yield* sql`DELETE FROM agent_brake_spawns WHERE day <> ${day}`;
      yield* sql`DELETE FROM agent_brake_forwarded WHERE charged_at < ${now - RETENTION_MS}`;
    }
    return true;
  }, sql.withTransaction);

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

    const hop = nextHop(yield* hopOf(input.sender));
    if (input.replay || input.action === "schedule") return { hop, target: target?.id };
    if (hop > settings.maxHops) {
      return yield* deny(
        "hop_limit",
        target?.id,
        "capability_denied",
        refusalMessage.hop_limit(hop, settings.maxHops),
      );
    }

    const cooldownMs = settings.wakeCooldownSeconds * 1000;
    // Only a wake counts: a send to a running turn steers or queues and starts nothing.
    if (input.action === "message" && target !== undefined && target.activeRunId === null) {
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

    if (input.action === "spawn") {
      const charged = yield* chargeSpawn(settings.dailySpawnBudget, input.requestKey).pipe(
        Effect.orElseSucceed(() => true),
      );
      if (!charged) {
        return yield* deny(
          "spawn_budget",
          undefined,
          "capability_denied",
          refusalMessage.spawn_budget(settings.dailySpawnBudget),
        );
      }
    }
    return { hop, target: target?.id };
  });

  return AgentBrakes.of({ admit, recordRun, hopOf });
});

/** Shares the server's one audit log instance by layer memoization, as CheckScripts does. */
export const layer = Layer.effect(AgentBrakes, make).pipe(Layer.provide(AuditLog.layerService));

const inert: AgentBrakes["Service"] = {
  admit: (input) => Effect.succeed({ hop: 1, target: input.targets?.[0] }),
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
 * of the brakes here (its own mode, its hop, this environment's spawn budget), and the caller's
 * hop is returned for `T3-Agent-Hop`. The other environment judges its own target.
 */
export const beforeForwarding = Effect.fn("AgentBrakes.beforeForwarding")(function* (
  scope: McpInvocationScope,
  tool: string,
  environmentId?: string,
  clientRequestId?: unknown,
) {
  const brakes = yield* lookup;
  const sender = senderOf(scope);
  const action = FORWARDED_ACTIONS[tool];
  if (action === undefined) return yield* brakes.hopOf(sender);
  const { hop } = yield* brakes.admit({
    action,
    operation: `${tool} (linked environment)`,
    sender,
    // The other environment replays a retry from its receipt, so this side must not refuse it.
    ...(typeof clientRequestId === "string"
      ? { requestKey: `${environmentId}:${tool}:${clientRequestId}` }
      : {}),
  });
  return hop - 1;
});
