import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as McpServer from "effect/ai/McpServer";

import * as MemoryStore from "./MemoryStore.ts";
import { asAgentIn, layerMemoryToolsTest, threads } from "./memory.testkit.ts";

const callTool = (name: string, args: Record<string, unknown>, threadId = threads.main.id) =>
  McpServer.McpServer.pipe(
    Effect.flatMap((server) => server.callTool({ name, arguments: args })),
    asAgentIn(threadId),
  );

const searchContents = (query: string) =>
  callTool("memory_search", { query }).pipe(
    Effect.map((result) =>
      (result.structuredContent as { items: ReadonlyArray<{ content: string }> }).items.map(
        ({ content }) => content,
      ),
    ),
  );

describe("memory MCP tools", () => {
  it.layer(layerMemoryToolsTest({ memoryEnabled: true }))((it) => {
    it.effect("an agent's memory waits for the user, then searches and retires", () =>
      Effect.gen(function* () {
        const store = yield* MemoryStore.MemoryStore;
        const proposed = yield* callTool("memory_remember", {
          content: "Deploys go through scripts/ship.sh",
        });
        const { id, status } = proposed.structuredContent as { id: string; status: string };
        expect(status).toBe("pending");
        expect(yield* searchContents("deploys")).toEqual([]);

        yield* store.accept(id);
        expect(yield* searchContents("deploys")).toEqual(["Deploys go through scripts/ship.sh"]);
        expect((yield* callTool("memory_forget", { id })).isError).toBe(false);
        expect(yield* searchContents("deploys")).toEqual([]);

        // Even in a turn a person started, the agent's write is a proposal.
        const saved = yield* callTool("memory_remember", { content: "Use pnpm", kind: "rule" });
        expect(saved.structuredContent).toMatchObject({ status: "pending" });
      }),
    );

    it.effect("a temporary thread can neither search nor remember", () =>
      Effect.gen(function* () {
        const store = yield* MemoryStore.MemoryStore;
        yield* store.setThreadMode(threads.other.id, "temporary");
        const search = yield* callTool("memory_search", { query: "pnpm" }, threads.other.id);
        const remember = yield* callTool("memory_remember", { content: "x" }, threads.other.id);
        for (const result of [search, remember]) {
          expect(result.isError).toBe(true);
          expect(JSON.stringify(result.content)).toContain("memory is temporary");
        }
      }),
    );

    it.effect("memory_forget_thread previews, then deletes only the caller's own thread", () =>
      Effect.gen(function* () {
        const store = yield* MemoryStore.MemoryStore;
        const saveIn = (thread: (typeof threads)[keyof typeof threads], content: string) =>
          Effect.flatMap(store.threadContext(thread), (context) =>
            store.remember({
              context,
              scope: `project:${thread.projectId}`,
              kind: "fact",
              content,
              actor: "user",
            }),
          );
        const own = yield* saveIn(threads.fork, "The fork's token is in vault");
        const others = yield* saveIn(threads.worktree, "The worktree uses port 4100");
        const forgetThread = (args: Record<string, unknown>) =>
          callTool("memory_forget_thread", args, threads.fork.id).pipe(
            Effect.map(
              (result) =>
                [
                  result.isError,
                  result.structuredContent as {
                    items: ReadonlyArray<{ id: string }>;
                    deleted: boolean;
                  },
                ] as const,
            ),
          );

        const [, preview] = yield* forgetThread({});
        expect(preview.deleted).toBe(false);
        expect(preview.items.map(({ id }) => id)).toEqual([own.id]);
        expect(yield* store.learningBlock(threads.fork.id)).toBeNull();

        // Another thread's item is not this thread's to forget.
        const [refused] = yield* forgetThread({ itemIds: [own.id, others.id] });
        expect(refused).toBe(true);
        expect((yield* store.get(others.id))._tag).toBe("Some");

        const [, deleted] = yield* forgetThread({ itemIds: [own.id] });
        expect(deleted.deleted).toBe(true);
        expect((yield* store.get(own.id))._tag).toBe("None");
        expect(yield* store.learningBlock(threads.fork.id)).toMatchObject({
          threadId: threads.fork.id,
        });
        const remember = yield* callTool("memory_remember", { content: "x" }, threads.fork.id);
        expect(remember.isError).toBe(true);
      }),
    );

    it.effect("memory_mode reads the mode and only makes it more private", () =>
      Effect.gen(function* () {
        const mode = (args: Record<string, unknown>) =>
          callTool("memory_mode", args, threads.clone.id).pipe(
            Effect.map((result) => (result.structuredContent as { mode: string }).mode),
          );
        expect(yield* mode({})).toBe("persistent");
        expect(yield* mode({ mode: "temporary" })).toBe("temporary");
        expect(yield* mode({ mode: "incognito" })).toBe("temporary");
        // Making it less private is not a mode the tool accepts; only the user promotes.
        const promote = yield* callTool(
          "memory_mode",
          { mode: "persistent" },
          threads.clone.id,
        ).pipe(Effect.exit);
        expect(promote._tag).toBe("Failure");
        expect(yield* mode({})).toBe("temporary");
      }),
    );
  });
});
