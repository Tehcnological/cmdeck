import * as Schema from "effect/Schema";
import * as Rpc from "effect/rpc/Rpc";

import { AuthFilesystemReadScope, EnvironmentAuthorizationError } from "../auth.ts";
import { ClaudeProjectTrustError } from "../workspaceFolders.ts";
import type { ForkRpcScopes } from "./rpc.ts";

export const methods = {
  claudeProjectTrustChanges: "cmdeck.claudeProjectTrust.changes",
} as const;

export const rpcs = [
  // Ticks after each Claude session decision and each trust or revoke, from any client.
  Rpc.make(methods.claudeProjectTrustChanges, {
    payload: Schema.Struct({}),
    success: Schema.Number,
    error: Schema.Union([ClaudeProjectTrustError, EnvironmentAuthorizationError]),
    stream: true,
  }),
] as const;

export const readScopes = {} as const;

export const scopes = {
  [methods.claudeProjectTrustChanges]: AuthFilesystemReadScope,
} as const satisfies ForkRpcScopes<typeof rpcs, typeof readScopes>;
