import * as Schema from "effect/Schema";
import * as Rpc from "effect/rpc/Rpc";

import {
  AuthOrchestrationReadScope,
  AuthSettingsWriteScope,
  EnvironmentAuthorizationError,
} from "../auth.ts";
import type { ForkRpcScopes } from "./rpc.ts";
import { WebPushError, WebPushSetEnabledInput, WebPushStatus } from "./webPush.ts";

export const methods = {
  webPushStatus: "cmdeck.webPush.status",
  webPushSetEnabled: "cmdeck.webPush.setEnabled",
} as const;

const WebPushRpcError = Schema.Union([WebPushError, EnvironmentAuthorizationError]);

export const rpcs = [
  Rpc.make(methods.webPushStatus, {
    payload: Schema.Struct({}),
    success: WebPushStatus,
    error: WebPushRpcError,
  }),
  Rpc.make(methods.webPushSetEnabled, {
    payload: WebPushSetEnabledInput,
    success: WebPushStatus,
    error: WebPushRpcError,
  }),
] as const;

export const readScopes = {
  [methods.webPushStatus]: AuthOrchestrationReadScope,
} as const;

export const scopes = {
  [methods.webPushSetEnabled]: AuthSettingsWriteScope,
} as const satisfies ForkRpcScopes<typeof rpcs, typeof readScopes>;
