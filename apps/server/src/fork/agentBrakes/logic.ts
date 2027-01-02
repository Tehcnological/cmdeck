// Ported from Podium@1c70915 apps/server/src/modules/messages/brakes.ts, Jean@aeee6b5
// jean-core/src/chat/delegation.rs and KiroCrew@b75544f0 src/kiro_crew/dashboard/
// session_control_parts/target_authorization.py (all Apache-2.0); changes are listed in
// third-party-licenses.config.json.
import type { NodeId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2Subagent } from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";

/** A cooldown this short is waited out inside the call; a longer one is refused with its wait. */
export const MAX_COOLDOWN_WAIT_MS = 60_000;

/**
 * Maximum times the same directed sender -> target edge may repeat within one root chain.
 * Allows an initial request plus one follow-up clarification, then stops ping-pong or ring cycles.
 */
export const MAX_EDGE_REPEATS = 2;

export type BrakeAction = "message" | "spawn" | "schedule";

export type BrakeRefusalReason =
  | "ephemeral_caller"
  | "ambiguous_target"
  | "self_target"
  | "not_visible"
  | "hop_limit"
  | "cycle_detected"
  | "chain_message_budget"
  | "chain_spawn_budget"
  | "duplicate_delegation"
  | "wake_cooldown"
  | "spawn_budget";

/** The UTC day a time falls on, as the spawn budget counts it. */
export const utcDay = (millis: number) =>
  DateTime.formatIso(DateTime.makeUnsafe(millis)).slice(0, 10);

/** The depth a spawned child starts at: one past the sender's. */
export const nextHop = (senderHop: number) => senderHop + 1;

/**
 * Delegation depth propagation by action class:
 * - `spawn` (delegations and thread launches) consumes one level of recursive depth.
 * - `message` (cross-thread corroboration) and `schedule` carry the sender's depth unchanged so
 *   ordinary coordination never exhausts delegation depth and cannot launder a deeper spawn.
 */
export const nextDelegationDepth = (senderDepth: number, action: BrakeAction) =>
  action === "spawn" ? nextHop(senderDepth) : senderDepth;

export interface DelegationDedupInput {
  readonly task: string;
  readonly projectId?: string | undefined;
  readonly environmentId?: string | undefined;
  readonly driverKind?: string | undefined;
  readonly providerInstanceId?: string | undefined;
  readonly model?: string | undefined;
}

export const normalizeTaskPrompt = (task: string) => task.trim().replace(/\s+/gu, " ");

export const delegationDedupSignature = (threadId: ThreadId, input: DelegationDedupInput) =>
  JSON.stringify([
    threadId,
    normalizeTaskPrompt(input.task),
    input.environmentId ?? "",
    input.projectId ?? "",
    input.driverKind ?? "",
    input.providerInstanceId ?? "",
    input.model ?? "",
  ]);

export const isActiveSubagentStatus = (status: OrchestrationV2Subagent["status"]) =>
  status === "pending" || status === "running" || status === "waiting";

export interface RemoteTaskDedupMeta {
  readonly projectId?: string | undefined;
  readonly driverKind?: string | undefined;
}

/**
 * Finds an already-active app-owned delegation on the same parent thread with the same normalized
 * prompt and target, so an agent retrying without `clientRequestId` does not spawn duplicate live
 * workers. Finished/failed/cancelled tasks are ignored so sequential re-runs still work.
 */
export const findDuplicateActiveSubagent = (
  subagents: ReadonlyArray<
    Pick<
      OrchestrationV2Subagent,
      | "id"
      | "origin"
      | "driver"
      | "status"
      | "completedAt"
      | "prompt"
      | "providerInstanceId"
      | "model"
      | "modelSelection"
      | "childThreadId"
      | "remoteChild"
    >
  >,
  input: DelegationDedupInput,
  childProjectIdOf?: (childThreadId: ThreadId) => string | undefined,
  remoteMetaOf?: (taskId: NodeId) => RemoteTaskDedupMeta | undefined,
): NodeId | undefined => {
  const normalized = normalizeTaskPrompt(input.task);
  if (normalized === "") return undefined;
  for (const subagent of subagents) {
    if (subagent.origin !== "app_owned") continue;
    if (!isActiveSubagentStatus(subagent.status) || subagent.completedAt !== null) continue;
    if (normalizeTaskPrompt(subagent.prompt) !== normalized) continue;
    const remoteEnv = subagent.remoteChild?.environmentId;
    if ((input.environmentId ?? undefined) !== remoteEnv) continue;
    const remoteMeta = subagent.remoteChild !== undefined ? remoteMetaOf?.(subagent.id) : undefined;
    if (input.driverKind !== undefined) {
      if (subagent.remoteChild !== undefined) {
        // Remote subagents always record `driver: "remote"`; match against recorded target driverKind.
        if (remoteMeta?.driverKind !== undefined && remoteMeta.driverKind !== input.driverKind) {
          continue;
        }
      } else if (subagent.driver !== input.driverKind) {
        continue;
      }
    }
    if (
      input.providerInstanceId !== undefined &&
      subagent.providerInstanceId !== input.providerInstanceId
    ) {
      continue;
    }
    const existingModel = subagent.model ?? subagent.modelSelection?.model ?? undefined;
    if (input.model !== undefined && existingModel !== undefined && existingModel !== input.model) {
      continue;
    }
    if (input.projectId !== undefined) {
      if (subagent.childThreadId !== null) {
        const existingProjectId = childProjectIdOf?.(subagent.childThreadId);
        if (existingProjectId !== undefined && existingProjectId !== input.projectId) {
          continue;
        }
      } else if (subagent.remoteChild !== undefined) {
        // Remote subagent projections do not carry target projectId unless recorded in-process;
        // do not falsely collide two different remote projects when the existing project is unknown.
        const existingRemoteProjectId = remoteMeta?.projectId;
        if (existingRemoteProjectId === undefined || existingRemoteProjectId !== input.projectId) {
          continue;
        }
      }
    }
    return subagent.id;
  }
  return undefined;
};

/**
 * What a target address resolves to: one thread, none, or more than one. An address names
 * several threads only through a name or a link, which the room router (WI-4.01) will pass.
 */
export const resolveCandidates = <T extends { readonly id: ThreadId }>(
  found: ReadonlyArray<T>,
):
  | { readonly kind: "one"; readonly thread: T }
  | { readonly kind: "none" }
  | { readonly kind: "ambiguous" } => {
  const distinct = [...new Map(found.map((thread) => [thread.id, thread])).values()];
  if (distinct.length === 0) return { kind: "none" };
  if (distinct.length > 1) return { kind: "ambiguous" };
  return { kind: "one", thread: distinct[0]! };
};

/** Seconds left on a cooldown, rounded up so "0 seconds" is never said. */
const secondsLeft = (millis: number) => Math.max(1, Math.ceil(millis / 1000));

export const refusalMessage = {
  ephemeral_caller: () =>
    "This thread is incognito or temporary, so it cannot send work to other threads: nothing it does may be kept outside it.",
  ambiguous_target: (address: string, matches: number) =>
    `\`${address}\` matches ${matches} threads. Pass the exact thread id.`,
  self_target: () => "A thread cannot send to itself. Continue the work in this turn instead.",
  hop_limit: (hop: number, maxHops: number) =>
    `This would be delegation depth ${hop} in a chain of nested agent spawns, and the limit is ${maxHops}. Finish here and report back instead of spawning deeper.`,
  cycle_detected: (target: string, maxRepeats: number) =>
    `This coordination chain already sent to ${target} ${maxRepeats} times from the same sender, indicating a reply loop. Finish here and report to the user instead of sending again.`,
  chain_message_budget: (budget: number) =>
    `This coordination chain has already sent ${budget} cross-thread messages, the per-task limit. Finish here and report to the user; they can raise the limit in Settings.`,
  chain_spawn_budget: (budget: number) =>
    `This task chain has already started ${budget} delegated workers or threads, the per-task limit. Finish here and report to the user; they can raise the limit in Settings.`,
  duplicate_delegation: (taskId: NodeId) =>
    `An identical active delegation (${taskId}) is already running on this thread. Wait for it with task_status or cancel it before delegating the same task again.`,
  wake_cooldown: (threadId: ThreadId, cooldownSeconds: number, waitMillis: number) =>
    `This sender already woke thread ${threadId} within the last ${cooldownSeconds}s. Try again in ${secondsLeft(waitMillis)}s, or wait for its answer with t3_thread_wait.`,
  spawn_budget: (budget: number) =>
    `Agents in this environment have started ${budget} threads today, the daily limit. Ask the user before starting more; they can raise the limit in Settings.`,
} as const;
