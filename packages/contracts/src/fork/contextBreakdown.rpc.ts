import * as Schema from "effect/Schema";
import * as Rpc from "effect/rpc/Rpc";

import { AuthOrchestrationReadScope, EnvironmentAuthorizationError } from "../auth.ts";
import {
  ContextBreakdown,
  ContextBreakdownError,
  ContextBreakdownThreadInput,
} from "./contextBreakdown.ts";
import type { ForkRpcScopes } from "./rpc.ts";

export const methods = {
  contextBreakdownGet: "cmdeck.contextBreakdown.get",
} as const;

export const rpcs = [
  Rpc.make(methods.contextBreakdownGet, {
    payload: ContextBreakdownThreadInput,
    success: Schema.NullOr(ContextBreakdown),
    error: Schema.Union([ContextBreakdownError, EnvironmentAuthorizationError]),
  }),
] as const;

export const readScopes = {
  [methods.contextBreakdownGet]: AuthOrchestrationReadScope,
} as const;

export const scopes = {} as const satisfies ForkRpcScopes<typeof rpcs, typeof readScopes>;
