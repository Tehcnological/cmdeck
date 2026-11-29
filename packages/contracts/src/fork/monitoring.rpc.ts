import * as Schema from "effect/Schema";
import * as Rpc from "effect/rpc/Rpc";

import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  EnvironmentAuthorizationError,
} from "../auth.ts";
import {
  HeartbeatError,
  HeartbeatStatus,
  LoopPause,
  LoopPauseClearInput,
  LoopPauseError,
} from "./monitoring.ts";
import type { ForkRpcScopes } from "./rpc.ts";

export const methods = {
  heartbeatStatus: "cmdeck.heartbeat.status",
  loopPausesList: "cmdeck.loopPauses.list",
  loopPausesClear: "cmdeck.loopPauses.clear",
} as const;

const LoopPauseFailure = Schema.Union([LoopPauseError, EnvironmentAuthorizationError]);

export const rpcs = [
  Rpc.make(methods.heartbeatStatus, {
    payload: Schema.Struct({}),
    success: HeartbeatStatus,
    error: Schema.Union([HeartbeatError, EnvironmentAuthorizationError]),
  }),
  Rpc.make(methods.loopPausesList, {
    payload: Schema.Struct({}),
    success: Schema.Array(LoopPause),
    error: LoopPauseFailure,
  }),
  Rpc.make(methods.loopPausesClear, {
    payload: LoopPauseClearInput,
    error: LoopPauseFailure,
  }),
] as const;

export const readScopes = {
  [methods.heartbeatStatus]: AuthOrchestrationReadScope,
  [methods.loopPausesList]: AuthOrchestrationReadScope,
} as const;

export const scopes = {
  // Resume turns the paused scheduled task back on, which needs what editing the task needs.
  [methods.loopPausesClear]: AuthOrchestrationOperateScope,
} as const satisfies ForkRpcScopes<typeof rpcs, typeof readScopes>;
