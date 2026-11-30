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
  tailscaleServeCheckRemove: "cmdeck.tailscaleServeCheck.remove",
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
  // Fix and remove change this machine's Tailscale config, so only a person's click runs them.
  Rpc.make(methods.tailscaleServeCheckFix, {
    payload: Schema.Struct({}),
    success: TailscaleServeCheckStatus,
    error: TailscaleServeCheckRpcError,
  }),
  Rpc.make(methods.tailscaleServeCheckRemove, {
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
  [methods.tailscaleServeCheckRemove]: AuthAccessWriteScope,
} as const satisfies ForkRpcScopes<typeof rpcs, typeof readScopes>;
