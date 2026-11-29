import * as Schema from "effect/Schema";
import * as Rpc from "effect/rpc/Rpc";

import { AuthProvidersManageScope, EnvironmentAuthorizationError } from "../auth.ts";
import {
  LocalEngineActionResult,
  LocalEngineControlInput,
  LocalEngineError,
  LocalEngineModelInput,
  LocalEngineSaveConfigInput,
  LocalEngineStatus,
  LocalEnginesList,
  LocalEnginesListInput,
} from "./localEngines.ts";
import type { ForkRpcScopes } from "./rpc.ts";

export const methods = {
  localEnginesList: "cmdeck.localEngines.list",
  localEnginesControl: "cmdeck.localEngines.control",
  localEnginesModel: "cmdeck.localEngines.model",
  localEnginesSaveConfig: "cmdeck.localEngines.saveConfig",
} as const;

const error = Schema.Union([LocalEngineError, EnvironmentAuthorizationError]);

export const rpcs = [
  Rpc.make(methods.localEnginesList, {
    payload: LocalEnginesListInput,
    success: LocalEnginesList,
    error,
  }),
  Rpc.make(methods.localEnginesControl, {
    payload: LocalEngineControlInput,
    success: LocalEngineActionResult,
    error,
  }),
  Rpc.make(methods.localEnginesModel, {
    payload: LocalEngineModelInput,
    success: LocalEngineActionResult,
    error,
  }),
  Rpc.make(methods.localEnginesSaveConfig, {
    payload: LocalEngineSaveConfigInput,
    success: LocalEngineStatus,
    error,
  }),
] as const;

// Listing probes local ports and runs version commands, and its logs may name paths and models.
export const readScopes = {
  [methods.localEnginesList]: AuthProvidersManageScope,
} as const;

export const scopes = {
  [methods.localEnginesControl]: AuthProvidersManageScope,
  [methods.localEnginesModel]: AuthProvidersManageScope,
  // The saved extra arguments are what `control` later launches, so settings writers may not set them.
  [methods.localEnginesSaveConfig]: AuthProvidersManageScope,
} as const satisfies ForkRpcScopes<typeof rpcs, typeof readScopes>;
