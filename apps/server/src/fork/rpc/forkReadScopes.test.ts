import { AuthOrchestrationReadScope, AuthTerminalOperateScope } from "@t3tools/contracts/auth";
import { clientRpcRequiredScopes } from "@t3tools/contracts/clientRpcPermissions";
import {
  CMDECK_WS_METHODS,
  FORK_RPC_READ_SCOPES,
  type ForkRpcScopes,
  type ForkWsRpcGroup,
} from "@t3tools/contracts/fork";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import { describe, expect, it } from "@effect/vitest";
import type * as RpcGroup from "effect/rpc/RpcGroup";

import * as RpcAuthorization from "../../auth/RpcAuthorization.ts";

describe("fork read scopes", () => {
  it("are checked by the server", () => {
    // Pinned by name: iterating the map alone passes if a read moves back to FORK_RPC_SCOPES.
    expect(Object.keys(FORK_RPC_READ_SCOPES).length).toBeGreaterThan(0);
    for (const method of [
      CMDECK_WS_METHODS.status,
      CMDECK_WS_METHODS.notificationChannelsList,
      CMDECK_WS_METHODS.decisionsStatus,
    ]) {
      expect(FORK_RPC_READ_SCOPES).toHaveProperty([method], AuthOrchestrationReadScope);
    }
    for (const [method, scope] of Object.entries(FORK_RPC_READ_SCOPES)) {
      expect(RpcAuthorization.RPC_REQUIRED_SCOPES).toHaveProperty([method], scope);
    }
    expect(RpcAuthorization.RPC_REQUIRED_SCOPES).toHaveProperty(
      [CMDECK_WS_METHODS.notificationChannelsList],
      AuthOrchestrationReadScope,
    );
    expect(RpcAuthorization.RPC_REQUIRED_SCOPES).toHaveProperty(
      [CMDECK_WS_METHODS.workLedgerList],
      AuthOrchestrationReadScope,
    );
    expect(RpcAuthorization.RPC_REQUIRED_SCOPES).toHaveProperty(
      [CMDECK_WS_METHODS.checkScriptsList],
      AuthOrchestrationReadScope,
    );
    expect(RpcAuthorization.RPC_REQUIRED_SCOPES).toHaveProperty(
      [CMDECK_WS_METHODS.botsList],
      AuthOrchestrationReadScope,
    );
    for (const method of [
      CMDECK_WS_METHODS.memoryList,
      CMDECK_WS_METHODS.memoryRevisions,
      CMDECK_WS_METHODS.memoryPreviewEdit,
      CMDECK_WS_METHODS.memoryThreadMode,
      CMDECK_WS_METHODS.memoryInjections,
      // Settings and the palette read the container status from query atoms.
      CMDECK_WS_METHODS.sandboxStatus,
    ]) {
      expect(RpcAuthorization.RPC_REQUIRED_SCOPES).toHaveProperty(
        [method],
        AuthOrchestrationReadScope,
      );
      expect(clientRpcRequiredScopes(method, {})).toEqual([]);
    }
    expect(RpcAuthorization.RPC_REQUIRED_SCOPES).toHaveProperty(
      [CMDECK_WS_METHODS.memoryEmbeddingsStatus],
      AuthOrchestrationReadScope,
    );
    expect(RpcAuthorization.RPC_REQUIRED_SCOPES).toHaveProperty(
      [CMDECK_WS_METHODS.messagePinsList],
      AuthOrchestrationReadScope,
    );
  });

  // A client-guarded method needs a command boundary; query atoms read with `request`.
  it("are not client-guarded, so query atoms can read them", () => {
    for (const method of Object.keys(FORK_RPC_READ_SCOPES)) {
      expect(clientRpcRequiredScopes(method, {})).toEqual([]);
    }
    expect(clientRpcRequiredScopes(CMDECK_WS_METHODS.workLedgerList, {})).toEqual([]);
  });

  it("refuse a key that is not a fork method", () => {
    type UpstreamRead = {
      readonly [CMDECK_WS_METHODS.status]: "orchestration:read";
      readonly [WS_METHODS.workflowsSaveDefinition]: "orchestration:read";
    };
    type ForkRpcs = ReadonlyArray<RpcGroup.Rpcs<typeof ForkWsRpcGroup>>;
    // @ts-expect-error Spread into RPC_REQUIRED_SCOPES, it would lower the upstream method's scope.
    type Rejected = ForkRpcScopes<ForkRpcs, UpstreamRead>;
    expect<Rejected | null>(null).toBeNull();
  });

  // Tectonic can read any file the server user can, so compiling is a shell-level action.
  it("compiling LaTeX needs a client that could run a shell", () => {
    expect(RpcAuthorization.RPC_REQUIRED_SCOPES).toHaveProperty(
      [CMDECK_WS_METHODS.latexCompile],
      AuthTerminalOperateScope,
    );
    expect(clientRpcRequiredScopes(CMDECK_WS_METHODS.latexCompile, {})).toContain(
      AuthTerminalOperateScope,
    );
  });
});
