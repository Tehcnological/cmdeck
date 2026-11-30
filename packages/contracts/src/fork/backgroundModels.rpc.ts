import * as Schema from "effect/Schema";
import * as Rpc from "effect/rpc/Rpc";

import {
  AuthOrchestrationReadScope,
  AuthProvidersManageScope,
  EnvironmentAuthorizationError,
} from "../auth.ts";
import { BackgroundModelNoticeKey, BackgroundModelNotices } from "./backgroundModels.ts";
import type { ForkRpcScopes } from "./rpc.ts";

export const methods = {
  backgroundModelsNotices: "cmdeck.backgroundModels.notices",
  backgroundModelsDismiss: "cmdeck.backgroundModels.dismiss",
} as const;

export const rpcs = [
  Rpc.make(methods.backgroundModelsNotices, {
    payload: Schema.Struct({}),
    success: BackgroundModelNotices,
    error: EnvironmentAuthorizationError,
  }),
  Rpc.make(methods.backgroundModelsDismiss, {
    payload: BackgroundModelNoticeKey,
    error: EnvironmentAuthorizationError,
  }),
] as const;

export const readScopes = {
  [methods.backgroundModelsNotices]: AuthOrchestrationReadScope,
} as const;

export const scopes = {
  [methods.backgroundModelsDismiss]: AuthProvidersManageScope,
} as const satisfies ForkRpcScopes<typeof rpcs, typeof readScopes>;
