import * as Schema from "effect/Schema";
import * as Rpc from "effect/rpc/Rpc";

import { AuthSettingsWriteScope, EnvironmentAuthorizationError } from "../auth.ts";
import { ServerSettingsError } from "../settings.ts";
import { LocalModelsSetInput, LocalModelsSetResult } from "./localModels.ts";
import type { ForkRpcScopes } from "./rpc.ts";

export const methods = {
  localModelsSet: "cmdeck.localModels.set",
} as const;

export const rpcs = [
  Rpc.make(methods.localModelsSet, {
    payload: LocalModelsSetInput,
    success: LocalModelsSetResult,
    error: Schema.Union([ServerSettingsError, EnvironmentAuthorizationError]),
  }),
] as const;

export const readScopes = {} as const;

export const scopes = {
  [methods.localModelsSet]: AuthSettingsWriteScope,
} as const satisfies ForkRpcScopes<typeof rpcs, typeof readScopes>;
