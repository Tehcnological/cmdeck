import * as Schema from "effect/Schema";
import * as Rpc from "effect/rpc/Rpc";

import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  EnvironmentAuthorizationError,
} from "../auth.ts";
import {
  AgentDisciplineError,
  DraftSubagentCapInput,
  DraftSubagentCapResult,
  SetDraftSubagentCapInput,
} from "./agentDiscipline.ts";
import type { ForkRpcScopes } from "./rpc.ts";

export const methods = {
  agentDisciplineDraftCap: "cmdeck.agentDiscipline.draftCap",
  agentDisciplineSetDraftCap: "cmdeck.agentDiscipline.setDraftCap",
} as const;

const AgentDisciplineRpcError = Schema.Union([AgentDisciplineError, EnvironmentAuthorizationError]);

export const rpcs = [
  Rpc.make(methods.agentDisciplineDraftCap, {
    payload: DraftSubagentCapInput,
    success: DraftSubagentCapResult,
    error: AgentDisciplineRpcError,
  }),
  Rpc.make(methods.agentDisciplineSetDraftCap, {
    payload: SetDraftSubagentCapInput,
    error: AgentDisciplineRpcError,
  }),
] as const;

export const readScopes = {
  [methods.agentDisciplineDraftCap]: AuthOrchestrationReadScope,
} as const;

export const scopes = {
  // RpcAuthorization raises this to the cap tag's scopes: a draft's cap loosens an agent limit too.
  [methods.agentDisciplineSetDraftCap]: AuthOrchestrationOperateScope,
} as const satisfies ForkRpcScopes<typeof rpcs, typeof readScopes>;
