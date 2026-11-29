import * as Schema from "effect/Schema";

import { NonNegativeInt, RunId, ThreadId } from "../baseSchemas.ts";

/**
 * What CMDeck added to a turn's provider prompt, by source. Only what CMDeck assembles and can
 * measure; the provider's own system prompt, tools and history are never estimated.
 */
export const ContextBreakdownCategory = Schema.Literals([
  "workingRules",
  "conductor",
  "botInstructions",
  "stateCard",
  "memory",
  "framing",
  "composerContexts",
  "attachments",
]);
export type ContextBreakdownCategory = typeof ContextBreakdownCategory.Type;

/** Text parts are measured in characters, attachments in bytes. Never tokens. */
export const ContextBreakdownPart = Schema.Struct({
  category: ContextBreakdownCategory,
  /** Entries, references or files in this part. */
  items: NonNegativeInt,
  size: NonNegativeInt,
  unit: Schema.Literals(["chars", "bytes"]),
});
export type ContextBreakdownPart = typeof ContextBreakdownPart.Type;

/** The thread's latest turn start. Sizes and categories only, never the injected text. */
export const ContextBreakdown = Schema.Struct({
  threadId: ThreadId,
  runId: RunId,
  recordedAt: Schema.String,
  parts: Schema.Array(ContextBreakdownPart),
});
export type ContextBreakdown = typeof ContextBreakdown.Type;

export const ContextBreakdownThreadInput = Schema.Struct({ threadId: ThreadId });

export class ContextBreakdownError extends Schema.TaggedError<ContextBreakdownError>()(
  "ContextBreakdownError",
  { cause: Schema.optionalKey(Schema.Defect()) },
) {
  override get message(): string {
    return "The context breakdown could not be read.";
  }
}
