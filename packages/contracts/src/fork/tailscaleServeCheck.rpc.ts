import * as Schema from "effect/Schema";
import * as Rpc from "effect/rpc/Rpc";

import {
  AuthAccessReadScope,
  AuthAccessWriteScope,
  EnvironmentAuthorizationError,
} from "../auth.ts";
import type { ForkRpcScopes } from "./rpc.ts";
import { TailscaleServeCheckError, TailscaleServeCheckStatus } from "./tailscaleServeCheck.ts";

export const methods = {
  tailscaleServeCheckStatus: "cmdeck.tailscaleServeCheck.status",
  tailscaleServeCheckFix: "cmdeck.tailscaleServeCheck.fix",
} as const;

const TailscaleServeCheckRpcError = Schema.Union([
  TailscaleServeCheckError,
  EnvironmentAuthorizationError,
]);

export const rpcs = [
  Rpc.make(methods.tailscaleServeCheckStatus, {
    payload: Schema.Struct({}),
    success: TailscaleServeCheckStatus,
    error: TailscaleServeCheckRpcError,
  }),
  // Changes this machine's Tailscale config, so only a person's click runs it; no MCP tool does.
  Rpc.make(methods.tailscaleServeCheckFix, {
    payload: Schema.Struct({}),
    success: TailscaleServeCheckStatus,
    error: TailscaleServeCheckRpcError,
  }),
] as const;

export const readScopes = {
  [methods.tailscaleServeCheckStatus]: AuthAccessReadScope,
} as const;

export const scopes = {
  [methods.tailscaleServeCheckFix]: AuthAccessWriteScope,
} as const satisfies ForkRpcScopes<typeof rpcs, typeof readScopes>;
