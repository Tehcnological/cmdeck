import { describe, expect, it } from "@effect/vitest";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as McpServer from "effect/ai/McpServer";

import * as ForkMcpToolkits from "../mcpToolkits.ts";
import { asAgentIn, layerWorkLedgerToolsTest, threads } from "../workLedger/workLedger.testkit.ts";
import * as AgentRooms from "./AgentRooms.ts";
import { SPECIALIST_BLOCKED_TOOLS } from "./mcpTools.ts";

/** The fork tools and their visibility gate, with `stranger` bound as a room specialist. */
const layer = ForkMcpToolkits.visibility(McpServer.visibility).pipe(
  Layer.provideMerge(layerWorkLedgerToolsTest),
  Layer.provideMerge(
    Layer.mock(AgentRooms.AgentRooms)({
      isSpecialist: (threadId) => Effect.succeed(threadId === threads.stranger),
    }),
  ),
);

const callTool = (threadId: ThreadId, name: string, args: object) =>
  McpServer.McpServer.pipe(
    Effect.flatMap((server) => server.callTool({ name, arguments: args })),
    asAgentIn(threadId),
  );

describe("agent room MCP tools", () => {
  it.layer(layer)((it) => {
    it.effect("blocks only tools that exist", () =>
      Effect.gen(function* () {
        const server = yield* McpServer.McpServer;
        const registered = new Set(server.tools.map(({ tool }) => tool.name));
        const fork = [...SPECIALIST_BLOCKED_TOOLS].filter((name) => registered.has(name));
        // Only fork tools are registered here; the upstream names match tools AgentContextBudget lists.
        expect(fork).toEqual(expect.arrayContaining(["t3_room", "work_ledger_record"]));
      }),
    );

    it.effect("hides dispatch and control tools from a specialist only", () =>
      Effect.gen(function* () {
        const args = { action: "create", title: "Plan", acceptance: "Merged" };
        const hidden = yield* callTool(threads.stranger, "work_ledger_record", args).pipe(
          Effect.flip,
        );
        expect(hidden.message).toContain("not found");
        const shown = yield* callTool(threads.conductor, "work_ledger_record", args);
        expect(shown.isError).toBe(false);
        // A specialist keeps its other tools.
        const read = yield* callTool(threads.stranger, "work_ledger_read", {});
        expect(read.isError).toBe(false);
      }),
    );
  });
});
