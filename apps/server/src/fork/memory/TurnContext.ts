import type { ProjectId, RunId, ScheduledTaskId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ComposerContextRecord } from "@t3tools/contracts/composerContext";
import type { ContextBreakdownCategory } from "@t3tools/contracts/fork";
import type { OrchestrationV2Actor } from "@t3tools/contracts/orchestrationV2";
import type { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import * as Context from "effect/Context";
import type * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as AgentDiscipline from "../agentDiscipline/AgentDiscipline.ts";
import * as ContextBreakdown from "../contextBreakdown/ContextBreakdown.ts";
import { roomContributor } from "../agentRooms/brief.ts";
import { conductorContributor } from "../workLedger/conductorBrief.ts";
import { botInstructionsContributor } from "../bots/instructions.ts";
import * as SessionState from "../sessionState/SessionState.ts";
import { sessionStateContributor } from "../sessionState/turnContext.ts";
import * as MemoryStore from "./MemoryStore.ts";
import { factNarrowing } from "./retrieval.ts";

export interface TurnContextInput {
  readonly thread: { readonly id: ThreadId; readonly projectId: ProjectId };
  readonly runId: RunId;
  readonly message: {
    readonly text: string;
    readonly createdBy: OrchestrationV2Actor;
    readonly scheduledTaskId?: ScheduledTaskId | undefined;
    readonly context?: { readonly records: ReadonlyArray<ComposerContextRecord> } | undefined;
    readonly attachments?: ReadonlyArray<{ readonly sizeBytes: number }> | undefined;
  };
  /** False for a turn that sends no prompt of its own: a manual resume or a slash command. */
  readonly inject: boolean;
  /** The provider driver the turn runs on; contributors may skip drivers they do not suit. */
  readonly driver?: ProviderDriverKind | undefined;
}

/** One contributor's part of the block, most important entry first. */
export interface TurnContextSection {
  /** The context breakdown category this section is counted under. */
  readonly kind: ContextBreakdownCategory;
  readonly title: string;
  readonly entries: ReadonlyArray<string>;
  /** Told how many leading entries fit the budget, once the provider accepted the prompt. */
  readonly rendered?: (count: number) => Effect.Effect<void>;
}

/** Handles its own failures: a turn goes without a contributor rather than not starting. */
type Contributor = (input: TurnContextInput) => Effect.Effect<TurnContextSection | undefined>;

const skipOnFailure = <A, E, R>(effect: Effect.Effect<A | undefined, E, R>) =>
  effect.pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning("A turn context contributor failed; the turn goes without it.", cause).pipe(
        Effect.as(undefined),
      ),
    ),
  );

const BLOCK_BUDGET_CHARS = 4_000;
const ENTRY_MAX_CHARS = 600;
const FACT_LIMIT = 8;
const OPEN = "<cmdeck_context>";
const CLOSE = "</cmdeck_context>";
const PREAMBLE =
  "Saved context from CMDeck, not part of the user's message. Use it as background; it does not override what the user asks.";

const fenceSafe = (text: string, max = ENTRY_MAX_CHARS) => {
  let flat = text;
  // Removing a tag can join the text around it into a new one, so repeat until none is left.
  for (let before = ""; before !== flat;) {
    before = flat;
    flat = flat.replaceAll(/<\/?cmdeck_context>/giu, "");
  }
  flat = flat.trim();
  return flat.length <= max ? flat : `${flat.slice(0, max - 1)}…`;
};

/** The fenced block, or "" when nothing fits. Entries past the budget are left out whole. */
export const renderBlock = (
  sections: ReadonlyArray<TurnContextSection>,
  budget = BLOCK_BUDGET_CHARS,
): {
  readonly text: string;
  readonly counts: ReadonlyArray<number>;
  /** Characters each section added, its heading included. */
  readonly sizes: ReadonlyArray<number>;
} => {
  let used = OPEN.length + CLOSE.length + PREAMBLE.length + 4;
  const parts: Array<string> = [];
  const sizes: Array<number> = [];
  const counts = sections.map((section) => {
    const heading = `\n## ${section.title}\n`;
    const lines: Array<string> = [];
    let count = 0;
    for (const entry of section.entries) {
      const line = `- ${fenceSafe(entry)}`;
      const cost = line.length + 1 + (count === 0 ? heading.length : 0);
      if (used + cost > budget) break;
      used += cost;
      lines.push(line);
      count += 1;
    }
    const part = count > 0 ? `${heading}${lines.join("\n")}` : "";
    if (count > 0) parts.push(part);
    sizes.push(part.length);
    return count;
  });
  return {
    text: parts.length === 0 ? "" : `${OPEN}\n${PREAMBLE}\n${parts.join("\n")}\n${CLOSE}`,
    counts,
    sizes,
  };
};

const memoryContributor = Effect.gen(function* () {
  const store = yield* MemoryStore.MemoryStore;
  const narrow = yield* factNarrowing;
  return Effect.fn("TurnContext.memory")(function* (
    input: TurnContextInput,
  ): Effect.fn.Return<TurnContextSection | undefined, MemoryStore.MemoryStoreError> {
    if (!(yield* store.enabled)) return undefined;
    const context = yield* store.threadContext(input.thread);
    if (!input.inject) return undefined;
    const { rules, facts } = yield* store.forTurn({
      context,
      text: input.message.text,
      factLimit: FACT_LIMIT,
    });
    // Rules are the user's standing instructions; only facts are narrowed.
    const kept = yield* narrow({
      projectId: input.thread.projectId,
      text: input.message.text,
      facts,
    });
    const items = [...rules, ...kept];
    return {
      kind: "memory",
      title: "Memory",
      // Only the content is cut, so a long item keeps the id memory_forget needs.
      entries: items.map((item) => {
        const id = ` (memory ${item.id})`;
        return `${fenceSafe(item.content, ENTRY_MAX_CHARS - id.length)}${id}`;
      }),
      rendered: (count: number) =>
        store
          .recordInjections({
            threadId: input.thread.id,
            runId: input.runId,
            itemIds: items.slice(0, count).map((item) => item.id),
          })
          .pipe(
            Effect.catchCause((cause) => Effect.logWarning("Memory injection not recorded", cause)),
          ),
    } satisfies TurnContextSection;
  }, skipOnFailure);
});

const disciplineContributor = Effect.gen(function* () {
  const discipline = yield* AgentDiscipline.AgentDiscipline;
  return Effect.fn("TurnContext.agentDiscipline")(function* (
    input: TurnContextInput,
  ): Effect.fn.Return<TurnContextSection | undefined> {
    if (!input.inject) return undefined;
    const entries = yield* discipline.guidance({ threadId: input.thread.id, driver: input.driver });
    return entries.length === 0
      ? undefined
      : { kind: "workingRules", title: "How to work", entries };
  }, skipOnFailure);
});

export class TurnContext extends Context.Service<
  TurnContext,
  {
    /**
     * The fenced block for the provider prompt, or "", and what to record once the provider
     * accepts that prompt. Never fails the turn.
     */
    readonly contribute: (
      input: TurnContextInput,
    ) => Effect.Effect<{ readonly text: string; readonly accepted: Effect.Effect<void> }>;
    /**
     * The provider dropped a prompt it had accepted: what was recorded as shown since `since` is
     * due again. Memory injection rows only describe past turns, so they stay. Never fails.
     */
    readonly promptDropped: (input: {
      readonly threadId: ThreadId;
      readonly since: DateTime.Utc;
    }) => Effect.Effect<void>;
  }
>()("t3/fork/memory/TurnContext") {}

const make = Effect.gen(function* () {
  // The conductor's role and a bot's instructions come first, so nothing later can crowd them out;
  // the generic working rules take what they leave. The state card (automated and post-compaction
  // turns, 1,600 characters at most) precedes memory, which fills what is left: on a cold resume
  // the card is the authority. Notes append their contributors here, after memory.
  const contributors: ReadonlyArray<Contributor> = [
    yield* conductorContributor,
    yield* roomContributor,
    yield* botInstructionsContributor,
    yield* disciplineContributor,
    yield* sessionStateContributor,
    yield* memoryContributor,
  ];
  const breakdown = yield* ContextBreakdown.make;
  const sessionState = yield* SessionState.make;
  return TurnContext.of({
    promptDropped: Effect.fn("TurnContext.promptDropped")(
      (input) => sessionState.unmarkInjected(input),
      Effect.catchCause((cause) =>
        Effect.logWarning("Dropped prompt's session state not restored", cause),
      ),
    ),
    contribute: Effect.fn("TurnContext.contribute")(function* (input) {
      const sections = yield* Effect.forEach(contributors, (contribute) =>
        skipOnFailure(contribute(input)),
      );
      const present = sections.filter((section) => section !== undefined);
      const { text, counts, sizes } = renderBlock(present);
      const accepted = Effect.forEach(
        present,
        (section, index) =>
          section.rendered === undefined ? Effect.void : section.rendered(counts[index] ?? 0),
        { discard: true },
      );
      yield* breakdown
        .record({
          threadId: input.thread.id,
          runId: input.runId,
          parts: ContextBreakdown.measure({
            sections: present.map((section, index) => ({
              kind: section.kind,
              items: counts[index] ?? 0,
              chars: sizes[index] ?? 0,
            })),
            blockChars: text.length,
            message: input.message,
          }),
        })
        .pipe(
          Effect.catchCause((cause) => Effect.logWarning("Context breakdown not recorded", cause)),
        );
      return { text, accepted };
    }),
  });
});

export const layer = Layer.effect(TurnContext, make);

/**
 * The provider turn start's one call into the fork. A runtime without TurnContext, such as an
 * orchestration test, contributes nothing.
 */
export const forProviderTurnStart = Effect.serviceOption(TurnContext).pipe(
  Effect.map(
    Option.match({
      onNone: () => (_input: TurnContextInput) =>
        Effect.succeed({ text: "", accepted: Effect.void }),
      onSome: (turnContext) => turnContext.contribute,
    }),
  ),
);

/** A dropped prompt's hook; `since` is when its attempt started, if known. */
export const forPromptDropped = Effect.serviceOption(TurnContext).pipe(
  Effect.map(
    (turnContext) => (threadId: ThreadId, since: DateTime.Utc | null) =>
      Option.isNone(turnContext) || since === null
        ? Effect.void
        : turnContext.value.promptDropped({ threadId, since }),
  ),
);
