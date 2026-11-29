// Ported from OpenHands software-agent-sdk@7cfef13a0aaf967d192b1db5e01ace609863dcce
// openhands-sdk/openhands/sdk/conversation/stuck_detector.py (MIT). Changes: events are fingerprints
// of turn items, one item is one call (no parallel-call or validation-error handling), no nudge,
// and the context-window check, unimplemented upstream, counts compactions in a row.

/** Most recent events scanned: 4 repeats of 2 events per cycle, plus room for messages. */
export const MAX_EVENTS_TO_SCAN = 20;

/** OpenHands' defaults (`StuckDetectionThresholds`). */
export const STUCK_THRESHOLDS = {
  actionObservation: 4,
  /** Stuck one repeat past this: the fourth failing call in a row. */
  actionError: 3,
  monologue: 3,
  alternatingPattern: 6,
  /** Fork-added: compactions in a row with nothing between them. */
  contextWindow: 3,
} as const;

/**
 * One step of an agent's run. `key` stands for the content (a hash), so two events are equal when
 * their kind, tool and key are. A tool call is an `action` followed by its `observation` or
 * `error`, both carrying the call's `callId`.
 */
export type LoopEvent =
  | { readonly kind: "user_message" }
  | { readonly kind: "agent_message" }
  | { readonly kind: "condensation" }
  | {
      readonly kind: "action" | "observation" | "error";
      readonly callId: string;
      readonly tool: string;
      readonly key: string;
    };

type ToolEvent = Extract<LoopEvent, { readonly callId: string }>;

export type StuckPattern =
  | "action_observation"
  | "action_error"
  | "monologue"
  | "alternating"
  | "context_window";

export interface StuckVerdict {
  readonly pattern: StuckPattern;
  readonly repetitions: number;
  /** The repeated tool, for the patterns that have one. */
  readonly tool: string | null;
}

const isAction = (event: LoopEvent): event is ToolEvent => event.kind === "action";
const isObservation = (event: LoopEvent): event is ToolEvent =>
  event.kind === "observation" || event.kind === "error";

const eventEq = (left: LoopEvent, right: LoopEvent): boolean => {
  if (left.kind !== right.kind) return false;
  if ("key" in left && "key" in right) return left.tool === right.tool && left.key === right.key;
  return true;
};

/** Events in the scan window after the last user message, if any. */
function eventsSinceLastUserMessage(
  history: ReadonlyArray<LoopEvent>,
  limit = MAX_EVENTS_TO_SCAN,
): ReadonlyArray<LoopEvent> {
  const events = history.slice(-limit);
  const lastUser = events.findLastIndex((event) => event.kind === "user_message");
  return lastUser === -1 ? events : events.slice(lastUser + 1);
}

/** The last `maxNeeded` actions and observations, most recent first. */
function collectActionsAndObservations(events: ReadonlyArray<LoopEvent>, maxNeeded: number) {
  const actions: Array<ToolEvent> = [];
  const observations: Array<ToolEvent> = [];
  for (let index = events.length - 1; index >= 0; index--) {
    const event = events[index]!;
    if (isAction(event) && actions.length < maxNeeded) actions.push(event);
    else if (isObservation(event) && observations.length < maxNeeded) observations.push(event);
    if (actions.length >= maxNeeded && observations.length >= maxNeeded) break;
  }
  return { actions, observations };
}

function isRepeatingActionObservation(
  actions: ReadonlyArray<ToolEvent>,
  observations: ReadonlyArray<ToolEvent>,
): boolean {
  const threshold = STUCK_THRESHOLDS.actionObservation;
  if (actions.length < threshold || observations.length < threshold) return false;
  return (
    actions.slice(0, threshold).every((action) => eventEq(actions[0]!, action)) &&
    observations.slice(0, threshold).every((observation) => eventEq(observations[0]!, observation))
  );
}

/** Trailing calls that repeat one action and each failed. */
function actionErrorStreak(
  actions: ReadonlyArray<ToolEvent>,
  observations: ReadonlyArray<ToolEvent>,
): number {
  const reference = actions[0];
  if (reference === undefined || observations.length === 0) return 0;
  const remaining = [...observations];
  let streak = 0;
  for (const action of actions) {
    const index = remaining.findIndex((observation) => observation.callId === action.callId);
    if (index === -1) break;
    const [observation] = remaining.splice(index, 1);
    if (observation!.kind !== "error" || !eventEq(reference, action)) break;
    streak += 1;
  }
  return streak;
}

function monologueLength(events: ReadonlyArray<LoopEvent>): number {
  let count = 0;
  for (let index = events.length - 1; index >= 0; index--) {
    const event = events[index]!;
    if (event.kind === "agent_message") count += 1;
    else if (event.kind === "condensation") continue;
    else break;
  }
  return count;
}

function isAlternating(events: ReadonlyArray<LoopEvent>): boolean {
  const threshold = STUCK_THRESHOLDS.alternatingPattern;
  const actions: Array<ToolEvent> = [];
  const observations: Array<ToolEvent> = [];
  for (let index = events.length - 1; index >= 0; index--) {
    const event = events[index]!;
    if (isAction(event) && actions.length < threshold) actions.push(event);
    else if (isObservation(event) && observations.length < threshold) observations.push(event);
    if (actions.length === threshold && observations.length === threshold) break;
  }
  if (actions.length < threshold || observations.length < threshold) return false;
  const alternates = (items: ReadonlyArray<ToolEvent>) =>
    items.slice(0, threshold - 2).every((item, index) => eventEq(item, items[index + 2]!));
  return alternates(actions) && alternates(observations);
}

function compactionsInARow(events: ReadonlyArray<LoopEvent>): number {
  let count = 0;
  for (let index = events.length - 1; index >= 0 && events[index]!.kind === "condensation"; index--)
    count += 1;
  return count;
}

/** Whether the run is stuck, and how; checks in OpenHands' order. */
export function detectStuck(history: ReadonlyArray<LoopEvent>): StuckVerdict | null {
  const events = eventsSinceLastUserMessage(history);
  const minThreshold = Math.min(
    STUCK_THRESHOLDS.actionObservation,
    STUCK_THRESHOLDS.actionError,
    STUCK_THRESHOLDS.monologue,
  );
  if (events.length < minThreshold) return null;

  const recent = collectActionsAndObservations(events, STUCK_THRESHOLDS.actionObservation);
  if (isRepeatingActionObservation(recent.actions, recent.observations)) {
    return {
      pattern: "action_observation",
      repetitions: STUCK_THRESHOLDS.actionObservation,
      tool: recent.actions[0]!.tool,
    };
  }

  const all = collectActionsAndObservations(events, events.length);
  const streak = actionErrorStreak(all.actions, all.observations);
  if (streak > STUCK_THRESHOLDS.actionError) {
    return { pattern: "action_error", repetitions: streak, tool: all.actions[0]!.tool };
  }

  const monologue = monologueLength(events);
  if (monologue >= STUCK_THRESHOLDS.monologue) {
    return { pattern: "monologue", repetitions: monologue, tool: null };
  }

  if (events.length >= STUCK_THRESHOLDS.alternatingPattern && isAlternating(events)) {
    return {
      pattern: "alternating",
      repetitions: STUCK_THRESHOLDS.alternatingPattern,
      tool: null,
    };
  }

  const compactions = compactionsInARow(events);
  if (compactions >= STUCK_THRESHOLDS.contextWindow) {
    return { pattern: "context_window", repetitions: compactions, tool: null };
  }
  return null;
}

/** Server-side English, for the interrupt reason and the notification. */
export function describeStuck(verdict: StuckVerdict): string {
  const tool = verdict.tool ?? "tool";
  switch (verdict.pattern) {
    case "action_observation":
      return `the same ${tool} call returned the same result ${verdict.repetitions} times in a row`;
    case "action_error":
      return `the same ${tool} call failed the same way ${verdict.repetitions} times in a row`;
    case "monologue":
      return `the agent sent ${verdict.repetitions} messages in a row without doing anything`;
    case "alternating":
      return `the agent kept alternating between the same two calls and results`;
    case "context_window":
      return `the context was compacted ${verdict.repetitions} times in a row`;
  }
}
