import {
  AuthAccessWriteScope,
  AuthOrchestrationOperateScope,
  AuthSettingsWriteScope,
} from "@t3tools/contracts/auth";
import { CommandId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { subagentCapTag } from "@t3tools/contracts/fork";
import { ORCHESTRATION_V2_WS_METHODS } from "@t3tools/contracts/orchestrationV2";
import { WsRpcGroup } from "@t3tools/contracts/rpc";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as RpcTest from "effect/rpc/RpcTest";

import * as RpcAuthorization from "../../auth/RpcAuthorization.ts";

const dispatchOnly = WsRpcGroup.omit(
  ...[...WsRpcGroup.requests.keys()].filter(
    (
      tag,
    ): tag is Exclude<
      keyof typeof RpcAuthorization.RPC_REQUIRED_SCOPES,
      typeof ORCHESTRATION_V2_WS_METHODS.dispatchCommand
    > => tag !== ORCHESTRATION_V2_WS_METHODS.dispatchCommand,
  ),
);

const tagCommand = (tag: string, tagged: boolean) => ({
  type: "thread.tag.set" as const,
  commandId: CommandId.make(`${tag}-${tagged}`),
  threadId: ThreadId.make("thread"),
  tag,
  tagged,
});

// A cap tag loosens an agent limit, and agents and MCP tokens can hold operate and settings:write.
it.effect("asks settings:write and access:write to set or clear a thread's subagent cap tag", () =>
  Effect.gen(function* () {
    const handled: string[] = [];
    const handler = dispatchOnly.toLayerHandler(
      ORCHESTRATION_V2_WS_METHODS.dispatchCommand,
      (command) =>
        Effect.sync(() => {
          handled.push(command.commandId);
          return { sequence: 1 };
        }),
    );
    const clientWith = (scopes: Parameters<typeof RpcAuthorization.layer>[0]) =>
      RpcTest.makeClient(dispatchOnly).pipe(
        Effect.provide(Layer.merge(handler, RpcAuthorization.layer(scopes))),
        Effect.map((client) => client[ORCHESTRATION_V2_WS_METHODS.dispatchCommand]),
      );
    const capCommands = [
      tagCommand(subagentCapTag("off"), true),
      tagCommand(subagentCapTag(8), true),
      tagCommand(subagentCapTag(2), false),
    ];

    const operator = yield* clientWith([AuthOrchestrationOperateScope]);
    yield* operator(tagCommand("review", true));
    for (const command of capCommands) {
      expect(yield* operator(command).pipe(Effect.flip)).toMatchObject({
        _tag: "EnvironmentAuthorizationError",
        requiredPermission: AuthSettingsWriteScope,
      });
    }
    const settingsWriter = yield* clientWith([
      AuthOrchestrationOperateScope,
      AuthSettingsWriteScope,
    ]);
    expect(yield* settingsWriter(capCommands[0]!).pipe(Effect.flip)).toMatchObject({
      requiredPermission: AuthAccessWriteScope,
    });

    const owner = yield* clientWith([
      AuthOrchestrationOperateScope,
      AuthSettingsWriteScope,
      AuthAccessWriteScope,
    ]);
    for (const command of capCommands) yield* owner(command);
    expect(handled).toEqual(["review-true", ...capCommands.map((command) => command.commandId)]);
  }).pipe(Effect.scoped),
);
