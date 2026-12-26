import { describe, expect, it } from "@effect/vitest";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import * as MemoryStore from "./MemoryStore.ts";
import { layerMemoryTest, threads } from "./memory.testkit.ts";

type TestThread = (typeof threads)[keyof typeof threads];

const save = Effect.fn("save")(function* (
  thread: TestThread,
  content: string,
  options: { readonly scope?: string; readonly actor?: MemoryStore.MemoryActor } = {},
) {
  const store = yield* MemoryStore.MemoryStore;
  return yield* store.remember({
    context: yield* store.threadContext(thread),
    scope: (options.scope ?? `project:${thread.projectId}`) as `project:${string}`,
    kind: "fact",
    content,
    actor: options.actor ?? "user",
  });
});

const rowCount = Effect.fn("rowCount")(function* (
  table: "memory_revisions" | "memory_injections" | "memory_embeddings",
  itemIds: ReadonlyArray<string>,
) {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{
    readonly count: number;
  }>`SELECT COUNT(*) AS count FROM ${sql(table)} WHERE item_id IN ${sql.in(itemIds)}`;
  return rows[0]?.count ?? 0;
});

const searchFinds = Effect.fn("searchFinds")(function* (thread: TestThread, query: string) {
  const store = yield* MemoryStore.MemoryStore;
  const context = yield* store.threadContext(thread);
  return (yield* store.search({ context, query, limit: 10 })).map((item) => item.content);
});

const idsOf = (items: ReadonlyArray<{ readonly id: string }>) => items.map((item) => item.id);

describe("MemoryStore: forget what a thread taught", () => {
  it.layer(layerMemoryTest({ memoryEnabled: true }))((it) => {
    it.effect("deletes exactly the previewed items, with everything derived from them", () =>
      Effect.gen(function* () {
        const store = yield* MemoryStore.MemoryStore;
        const sql = yield* SqlClient.SqlClient;
        const active = yield* save(threads.main, "The staging password rotates on Mondays");
        const global = yield* save(threads.main, "Prefer short commit titles", { scope: "global" });
        const proposed = yield* save(threads.main, "Staging lives on host blue", {
          actor: "agent",
        });
        const retired = yield* save(threads.main, "Staging used to be green");
        yield* store.forget({
          context: yield* store.threadContext(threads.main),
          itemId: retired.id,
        });
        const kept = yield* save(threads.worktree, "Staging deploys need a tag");
        yield* store.recordInjections({
          threadId: threads.worktree.id,
          runId: "run-1",
          itemIds: [active.id, kept.id],
        });
        yield* sql`INSERT INTO memory_embeddings (item_id, signature, vector, embedded_at)
          VALUES (${active.id}, 'test', ${new Uint8Array(4)}, '2026-11-28T00:00:00.000Z')`;

        const preview = yield* store.previewForgetThread(threads.main.id);
        expect(idsOf(preview.items).toSorted()).toEqual(
          [active.id, global.id, proposed.id, retired.id].toSorted(),
        );
        expect(preview.block).toBeNull();

        const deleted = yield* store.forgetThread({
          threadId: threads.main.id,
          itemIds: idsOf(preview.items),
        });
        expect(deleted).toEqual(preview.items);

        const forgotten = idsOf(preview.items);
        for (const itemId of forgotten) {
          expect(yield* store.get(itemId)).toMatchObject({ _tag: "None" });
        }
        expect(yield* rowCount("memory_revisions", forgotten)).toBe(0);
        expect(yield* rowCount("memory_injections", forgotten)).toBe(0);
        expect(yield* rowCount("memory_embeddings", forgotten)).toBe(0);
        expect(yield* searchFinds(threads.worktree, "staging")).toEqual([
          "Staging deploys need a tag",
        ]);
        expect(yield* rowCount("memory_injections", [kept.id])).toBe(1);

        const after = yield* store.previewForgetThread(threads.main.id);
        expect(after.items).toEqual([]);
        expect(after.block).toMatchObject({ threadId: threads.main.id, forgottenCount: 4 });
      }),
    );

    it.effect("refuses when the thread taught something after the preview", () =>
      Effect.gen(function* () {
        const store = yield* MemoryStore.MemoryStore;
        yield* save(threads.clone, "Use the clone's CI");
        const preview = yield* store.previewForgetThread(threads.clone.id);
        const late = yield* save(threads.clone, "Saved after the preview");

        const refused = yield* store
          .forgetThread({ threadId: threads.clone.id, itemIds: idsOf(preview.items) })
          .pipe(Effect.flip);
        expect(refused).toBeInstanceOf(MemoryStore.MemorySelectionStaleError);
        expect(refused).toMatchObject({ itemIds: [late.id] });
        const unchanged = yield* store.previewForgetThread(threads.clone.id);
        expect(unchanged.items).toHaveLength(2);
        expect(unchanged.block).toBeNull();

        // An id that is not the thread's is refused too, so nothing else can ride along.
        const other = yield* save(threads.other, "Another thread's fact");
        expect(
          yield* store
            .forgetThread({
              threadId: threads.clone.id,
              itemIds: [...idsOf(unchanged.items), other.id],
            })
            .pipe(Effect.flip),
        ).toBeInstanceOf(MemoryStore.MemorySelectionStaleError);
        expect(yield* store.get(other.id)).toMatchObject({ _tag: "Some" });
      }),
    );
  });
});

describe("MemoryStore: a forgotten thread learns nothing", () => {
  it.layer(layerMemoryTest({ memoryEnabled: true }))((it) => {
    it.effect("blocks the thread and its forks until a person unblocks it", () =>
      Effect.gen(function* () {
        const store = yield* MemoryStore.MemoryStore;
        yield* store.forgetThread({ threadId: threads.parent.id, itemIds: [] });

        for (const thread of [threads.parent, threads.fork, threads.forkOfFork]) {
          const context = yield* store.threadContext(thread);
          expect(context.learningBlocked).toBe(true);
          const refused = yield* save(thread, "Learned again").pipe(Effect.flip);
          expect(refused).toBeInstanceOf(MemoryStore.MemoryAccessDeniedError);
          expect(refused.message).toContain("were forgotten");
        }
        expect(yield* store.learningBlock(threads.forkOfFork.id)).toMatchObject({
          threadId: threads.parent.id,
        });
        // Reading saved memory is unchanged.
        yield* save(threads.main, "Releases ship on Thursdays");
        expect(yield* searchFinds(threads.fork, "releases")).toEqual([
          "Releases ship on Thursdays",
        ]);

        yield* store.unblockThread(threads.parent.id);
        expect(yield* store.learningBlocks).toEqual([]);
        expect((yield* store.threadContext(threads.fork)).learningBlocked).toBe(false);
        expect((yield* save(threads.fork, "Learned again")).content).toBe("Learned again");
      }),
    );

    it.effect("a save that read the thread before it was forgotten is refused", () =>
      Effect.gen(function* () {
        const store = yield* MemoryStore.MemoryStore;
        // A lesson pass reads the context, then waits on its model while the person forgets.
        const before = yield* store.threadContext(threads.other);
        expect(before.learningBlocked).toBe(false);
        yield* store.forgetThread({ threadId: threads.other.id, itemIds: [] });

        const refused = yield* store
          .remember({
            context: before,
            scope: `project:${threads.other.projectId}`,
            kind: "fact",
            content: "A lesson from the forgotten thread",
            actor: "agent",
          })
          .pipe(Effect.flip);
        expect(refused).toBeInstanceOf(MemoryStore.MemoryAccessDeniedError);
        expect((yield* store.previewForgetThread(threads.other.id)).items).toEqual([]);
      }),
    );

    it.effect(
      "a fork's save that read its context before the parent was forgotten is refused",
      () =>
        Effect.gen(function* () {
          const store = yield* MemoryStore.MemoryStore;
          const before = yield* store.threadContext(threads.fork);
          expect(before.learningBlocked).toBe(false);
          const saved = (yield* store.previewForgetThread(threads.fork.id)).items;
          yield* store.forgetThread({ threadId: threads.parent.id, itemIds: [] });

          const refused = yield* store
            .remember({
              context: before,
              scope: `project:${threads.fork.projectId}`,
              kind: "fact",
              content: "A lesson from a fork of the forgotten thread",
              actor: "agent",
            })
            .pipe(Effect.flip);
          expect(refused).toBeInstanceOf(MemoryStore.MemoryAccessDeniedError);
          expect((yield* store.previewForgetThread(threads.fork.id)).items).toEqual(saved);
          yield* store.unblockThread(threads.parent.id);
        }),
    );

    it.effect("forgetting a blocked thread again keeps its block and count", () =>
      Effect.gen(function* () {
        const store = yield* MemoryStore.MemoryStore;
        const id: ThreadId = threads.worktree.id;
        const first = yield* save(threads.worktree, "First fact");
        yield* store.forgetThread({ threadId: id, itemIds: [first.id] });
        yield* store.forgetThread({ threadId: id, itemIds: [] });
        expect(yield* store.learningBlock(id)).toMatchObject({ threadId: id, forgottenCount: 1 });
      }),
    );
  });
});
