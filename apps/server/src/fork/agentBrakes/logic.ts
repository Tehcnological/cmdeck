// Ported from Podium@1c70915 apps/server/src/modules/messages/brakes.ts, Jean@aeee6b5
// jean-core/src/chat/delegation.rs and KiroCrew@b75544f0 src/kiro_crew/dashboard/
// session_control_parts/target_authorization.py (all Apache-2.0); changes are listed in
// third-party-licenses.config.json.
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as DateTime from "effect/DateTime";

/** A cooldown this short is waited out inside the call; a longer one is refused with its wait. */
export const MAX_COOLDOWN_WAIT_MS = 60_000;

export type BrakeAction = "message" | "spawn" | "schedule";

export type BrakeRefusalReason =
  | "ephemeral_caller"
  | "ambiguous_target"
  | "self_target"
  | "not_visible"
  | "hop_limit"
  | "wake_cooldown"
  | "spawn_budget";

/** The UTC day a time falls on, as the spawn budget counts it. */
export const utcDay = (millis: number) =>
  DateTime.formatIso(DateTime.makeUnsafe(millis)).slice(0, 10);

/** The hop a message or new thread starts at: one past the sender's. */
export const nextHop = (senderHop: number) => senderHop + 1;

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
    `This would be hop ${hop} in a chain of agents handing work to each other, and the limit is ${maxHops}. Finish here and report to the user instead of passing the work on.`,
  wake_cooldown: (threadId: ThreadId, cooldownSeconds: number, waitMillis: number) =>
    `This sender already woke thread ${threadId} within the last ${cooldownSeconds}s. Try again in ${secondsLeft(waitMillis)}s, or wait for its answer with t3_thread_wait.`,
  spawn_budget: (budget: number) =>
    `Agents in this environment have started ${budget} threads today, the daily limit. Ask the user before starting more; they can raise the limit in Settings.`,
} as const;
