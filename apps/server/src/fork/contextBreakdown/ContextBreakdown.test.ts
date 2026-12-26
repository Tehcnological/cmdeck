import { describe, expect, it } from "@effect/vitest";
import { RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ComposerContextId, type ComposerContextRecord } from "@t3tools/contracts/composerContext";
import { formatComposerContextReference } from "@t3tools/shared/composerContextReferences";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import { layerMemoryTest, threads } from "../memory/memory.testkit.ts";
import * as MemoryStore from "../memory/MemoryStore.ts";
import * as TurnContext from "../memory/TurnContext.ts";
import * as ContextBreakdown from "./ContextBreakdown.ts";

const message = { text: "Fix the build" };

describe("measure", () => {
  it("sums sections by kind and charges the rest of the block to framing", () => {
    const parts = ContextBreakdown.measure({
      sections: [
        { kind: "workingRules", items: 2, chars: 120 },
        { kind: "memory", items: 3, chars: 300 },
        { kind: "memory", items: 1, chars: 50 },
        // Cut by the budget: nothing of it reached the provider.
        { kind: "stateCard", items: 0, chars: 0 },
      ],
      blockChars: 600,
      message,
    });
    expect(parts).toEqual([
      { category: "workingRules", items: 2, size: 120, unit: "chars" },
      { category: "memory", items: 4, size: 350, unit: "chars" },
      { category: "framing", items: 1, size: 130, unit: "chars" },
    ]);
  });

  it("reports nothing for a turn CMDeck added nothing to", () => {
    expect(ContextBreakdown.measure({ sections: [], blockChars: 0, message })).toEqual([]);
  });

  it("measures composer contexts as the characters they expand to and attachments in bytes", () => {
    const record: ComposerContextRecord = {
      version: 1,
      kind: "terminal",
      contextId: ComposerContextId.make("ctx-terminal-1"),
      label: "Terminal 1",
      terminalId: "terminal-1",
      terminalLabel: "Terminal 1",
      lineStart: 1,
      lineEnd: 2,
      text: "npm ERR! build failed",
    };
    const reference = formatComposerContextReference(record);
    const parts = ContextBreakdown.measure({
      sections: [],
      blockChars: 0,
      message: {
        text: `Look at ${reference} and ${reference}`,
        context: { records: [record] },
        attachments: [{ sizeBytes: 1_000 }, { sizeBytes: 24 }],
      },
    });
    const composer = parts.find((part) => part.category === "composerContexts");
    // The same reference twice is one context.
    expect(composer?.items).toBe(1);
    expect(composer?.size).toBeGreaterThan(0);
    expect(parts.find((part) => part.category === "attachments")).toEqual({
      category: "attachments",
      items: 2,
      size: 1_024,
      unit: "bytes",
    });
  });
});

describe("ContextBreakdown", () => {
  it.layer(ContextBreakdown.layer.pipe(Layer.provideMerge(SqlitePersistence.layerMemory)))((it) => {
    it.effect("keeps only the thread's latest turn", () =>
      Effect.gen(function* () {
        const breakdown = yield* ContextBreakdown.ContextBreakdown;
        const threadId = ThreadId.make("thread-breakdown");
        expect(yield* breakdown.get(threadId)).toBeNull();
        yield* breakdown.record({
          threadId,
          runId: RunId.make("run-1"),
          parts: [{ category: "memory", items: 1, size: 10, unit: "chars" }],
        });
        yield* breakdown.record({ threadId, runId: RunId.make("run-2"), parts: [] });
        const latest = yield* breakdown.get(threadId);
        expect(latest?.runId).toBe("run-2");
        expect(latest?.parts).toEqual([]);
      }),
    );
  });

  it.layer(
    ContextBreakdown.layer.pipe(Layer.provideMerge(layerMemoryTest({ memoryEnabled: true }))),
  )((it) => {
    it.effect("records the sizes a turn start injected, and none of the text", () =>
      Effect.gen(function* () {
        const store = yield* MemoryStore.MemoryStore;
        const context = yield* store.threadContext(threads.main);
        yield* store.remember({
          context,
          scope: "project:project-app",
          kind: "rule",
          content: "Use pnpm, not npm",
          actor: "user",
        });
        const { text: block } = yield* (yield* TurnContext.TurnContext).contribute({
          thread: threads.main,
          runId: RunId.make("run-measured"),
          message: { text: "How do I install?", createdBy: "user" },
          inject: true,
        });
        const recorded = yield* (yield* ContextBreakdown.ContextBreakdown).get(threads.main.id);
        expect(recorded?.runId).toBe("run-measured");
        const total = recorded?.parts.reduce((sum, part) => sum + part.size, 0);
        expect(total).toBe(block.length);
        expect(recorded?.parts.map((part) => part.category)).toContain("memory");
        expect(JSON.stringify(recorded)).not.toContain("pnpm");
      }),
    );
  });
});
