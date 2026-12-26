// Fork-only (WI-3.11). When a push is worth sending. The 5-second waiting threshold and 60-second
// per-session cooldown follow Agent of Empires@ed1b98da24 docs/push-notifications.md (MIT).
import type { ClientActivityLease } from "@t3tools/contracts/background";

/** A thread asking for input notifies only if it is still waiting this long after asking. */
export const STILL_WAITING_MS = 5_000;
/** One push per thread in this window, so a thread that flickers does not buzz the phone again. */
export const THREAD_COOLDOWN_MS = 60_000;

export type PushDecision = "send" | "answered" | "focused" | "cooldown";

export interface PushContext {
  readonly now: number;
  /** When this thread last pushed; undefined if never (or its message has no thread). */
  readonly lastPushedAt: number | undefined;
  /** Whether a CMDeck window or tab, on any device, is focused and in use right now. */
  readonly focused: boolean;
  /** For a needs-input message: whether its request is still pending. Null for other kinds. */
  readonly stillPending: boolean | null;
}

export const decide = (context: PushContext): PushDecision => {
  if (context.stillPending === false) return "answered";
  if (context.focused) return "focused";
  if (context.lastPushedAt !== undefined && context.now - context.lastPushedAt < THREAD_COOLDOWN_MS)
    return "cooldown";
  return "send";
};

/**
 * Someone is using CMDeck: a live lease that is visible, focused and saw input lately. Without the
 * input check, a desktop window left focused on an unattended machine would silence the phone.
 */
export const anyFocused = (leases: ReadonlyArray<ClientActivityLease>) =>
  leases.some((lease) => lease.visible && lease.focused && lease.recentlyInteracted);
