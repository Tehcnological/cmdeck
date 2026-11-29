import * as Schema from "effect/Schema";
import * as Rpc from "effect/rpc/Rpc";

import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  EnvironmentAuthorizationError,
} from "../auth.ts";
import {
  AgentRoomBindInput,
  AgentRoomError,
  AgentRoomPostInput,
  AgentRoomPostResult,
  AgentRoomReadResult,
  AgentRoomThreadInput,
  AgentRoomUnbindInput,
} from "./agentRooms.ts";
import type { ForkRpcScopes } from "./rpc.ts";

export const methods = {
  agentRoomRead: "cmdeck.agentRooms.read",
  agentRoomCreate: "cmdeck.agentRooms.create",
  agentRoomBind: "cmdeck.agentRooms.bind",
  agentRoomUnbind: "cmdeck.agentRooms.unbind",
  agentRoomClose: "cmdeck.agentRooms.close",
  agentRoomPost: "cmdeck.agentRooms.post",
  agentRoomChanges: "cmdeck.agentRooms.changes",
} as const;

const AgentRoomRpcError = Schema.Union([AgentRoomError, EnvironmentAuthorizationError]);

export const rpcs = [
  Rpc.make(methods.agentRoomRead, {
    payload: AgentRoomThreadInput,
    success: AgentRoomReadResult,
    error: AgentRoomRpcError,
  }),
  Rpc.make(methods.agentRoomCreate, { payload: AgentRoomThreadInput, error: AgentRoomRpcError }),
  Rpc.make(methods.agentRoomBind, { payload: AgentRoomBindInput, error: AgentRoomRpcError }),
  Rpc.make(methods.agentRoomUnbind, { payload: AgentRoomUnbindInput, error: AgentRoomRpcError }),
  Rpc.make(methods.agentRoomClose, { payload: AgentRoomThreadInput, error: AgentRoomRpcError }),
  Rpc.make(methods.agentRoomPost, {
    payload: AgentRoomPostInput,
    success: AgentRoomPostResult,
    error: AgentRoomRpcError,
  }),
  Rpc.make(methods.agentRoomChanges, {
    payload: AgentRoomThreadInput,
    success: Schema.Number,
    error: AgentRoomRpcError,
    stream: true,
  }),
] as const;

export const readScopes = {
  [methods.agentRoomRead]: AuthOrchestrationReadScope,
} as const;

export const scopes = {
  // A room forwards messages between threads, so changing one acts on those threads.
  [methods.agentRoomCreate]: AuthOrchestrationOperateScope,
  [methods.agentRoomBind]: AuthOrchestrationOperateScope,
  [methods.agentRoomUnbind]: AuthOrchestrationOperateScope,
  [methods.agentRoomClose]: AuthOrchestrationOperateScope,
  [methods.agentRoomPost]: AuthOrchestrationOperateScope,
  [methods.agentRoomChanges]: AuthOrchestrationReadScope,
} as const satisfies ForkRpcScopes<typeof rpcs, typeof readScopes>;
