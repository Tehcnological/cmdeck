import { RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ComposerContextRecord } from "@t3tools/contracts/composerContext";
import {
  type ContextBreakdown as ContextBreakdownValue,
  type ContextBreakdownCategory,
  ContextBreakdownError,
  ContextBreakdownPart,
} from "@t3tools/contracts/fork";
import {
  collectComposerContextReferences,
  projectComposerContextForProvider,
} from "@t3tools/shared/composerContextReferences";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

/** One rendered section of the CMDeck block, as `renderBlock` measured it. */
export interface MeasuredSection {
  readonly kind: ContextBreakdownCategory;
  readonly items: number;
  readonly chars: number;
}

export interface MeasureInput {
  readonly sections: ReadonlyArray<MeasuredSection>;
  /** The whole fenced block, or 0 when nothing was injected. */
  readonly blockChars: number;
  readonly message: {
    readonly text: string;
    readonly context?: { readonly records: ReadonlyArray<ComposerContextRecord> } | undefined;
    readonly attachments?: ReadonlyArray<{ readonly sizeBytes: number }> | undefined;
  };
}

/**
 * The parts CMDeck measured for one turn. Sections of one kind add up; whatever the block spends
 * outside its sections (fence, preamble, separators) is framing; empty parts are left out.
 */
export const measure = (input: MeasureInput): ReadonlyArray<ContextBreakdownPart> => {
  const byKind = new Map<ContextBreakdownCategory, { items: number; size: number }>();
  let sectionChars = 0;
  for (const section of input.sections) {
    if (section.items === 0) continue;
    const current = byKind.get(section.kind) ?? { items: 0, size: 0 };
    byKind.set(section.kind, {
      items: current.items + section.items,
      size: current.size + section.chars,
    });
    sectionChars += section.chars;
  }
  const parts: Array<ContextBreakdownPart> = [...byKind].map(([category, part]) => ({
    category,
    ...part,
    unit: "chars",
  }));
  if (input.blockChars > sectionChars) {
    parts.push({
      category: "framing",
      items: 1,
      size: input.blockChars - sectionChars,
      unit: "chars",
    });
  }
  const { text } = input.message;
  const references = new Set(
    collectComposerContextReferences(text).map((occurrence) => occurrence.contextId),
  ).size;
  if (references > 0) {
    const projected = projectComposerContextForProvider({
      text,
      records: input.message.context?.records ?? [],
    });
    parts.push({
      category: "composerContexts",
      items: references,
      size: Math.max(0, projected.length - text.length),
      unit: "chars",
    });
  }
  const attachments = input.message.attachments ?? [];
  if (attachments.length > 0) {
    parts.push({
      category: "attachments",
      items: attachments.length,
      size: attachments.reduce((total, attachment) => total + attachment.sizeBytes, 0),
      unit: "bytes",
    });
  }
  return parts;
};

const PartsJson = Schema.fromJsonString(Schema.Array(ContextBreakdownPart));
const decodeParts = Schema.decodeUnknownEffect(PartsJson);
const encodeParts = Schema.encodeEffect(PartsJson);

export class ContextBreakdown extends Context.Service<
  ContextBreakdown,
  {
    /** Replaces the thread's breakdown with this turn's. */
    readonly record: (input: {
      readonly threadId: ThreadId;
      readonly runId: RunId;
      readonly parts: ReadonlyArray<ContextBreakdownPart>;
    }) => Effect.Effect<void, ContextBreakdownError>;
    readonly get: (
      threadId: ThreadId,
    ) => Effect.Effect<ContextBreakdownValue | null, ContextBreakdownError>;
  }
>()("t3/fork/contextBreakdown/ContextBreakdown") {}

/** Needs only SQL, so the turn context builds its own instance beneath orchestration. */
export const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const unavailable = Effect.mapError((cause: unknown) => new ContextBreakdownError({ cause }));

  const record = Effect.fn("ContextBreakdown.record")(function* (input: {
    readonly threadId: ThreadId;
    readonly runId: RunId;
    readonly parts: ReadonlyArray<ContextBreakdownPart>;
  }) {
    const recordedAt = DateTime.formatIso(yield* DateTime.now);
    const partsJson = yield* encodeParts(input.parts).pipe(unavailable);
    yield* sql`INSERT INTO context_breakdowns (thread_id, run_id, recorded_at, parts_json)
      VALUES (${input.threadId}, ${input.runId}, ${recordedAt}, ${partsJson})
      ON CONFLICT (thread_id) DO UPDATE SET run_id = excluded.run_id,
        recorded_at = excluded.recorded_at, parts_json = excluded.parts_json`.pipe(unavailable);
  });

  const get = Effect.fn("ContextBreakdown.get")(function* (threadId: ThreadId) {
    const [row] = yield* sql<{
      readonly runId: string;
      readonly recordedAt: string;
      readonly partsJson: string;
    }>`SELECT run_id AS "runId", recorded_at AS "recordedAt", parts_json AS "partsJson"
      FROM context_breakdowns WHERE thread_id = ${threadId}`.pipe(unavailable);
    if (row === undefined) return null;
    const parts = yield* decodeParts(row.partsJson).pipe(unavailable);
    return {
      threadId,
      runId: RunId.make(row.runId),
      recordedAt: row.recordedAt,
      parts,
    } satisfies ContextBreakdownValue;
  });

  return ContextBreakdown.of({ record, get });
});

export const layer = Layer.effect(ContextBreakdown, make);
