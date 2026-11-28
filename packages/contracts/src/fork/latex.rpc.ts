import * as Schema from "effect/Schema";
import * as Rpc from "effect/rpc/Rpc";

import {
  AuthFilesystemReadScope,
  AuthTerminalOperateScope,
  EnvironmentAuthorizationError,
} from "../auth.ts";
import { LatexCompileInput, LatexCompileResult, LatexError, LatexStatus } from "./latex.ts";
import type { ForkRpcScopes } from "./rpc.ts";

export const methods = {
  latexStatus: "cmdeck.latex.status",
  latexCompile: "cmdeck.latex.compile",
} as const;

export const rpcs = [
  Rpc.make(methods.latexStatus, {
    payload: Schema.Struct({}),
    success: LatexStatus,
    error: EnvironmentAuthorizationError,
  }),
  Rpc.make(methods.latexCompile, {
    payload: LatexCompileInput,
    success: LatexCompileResult,
    error: Schema.Union([LatexError, EnvironmentAuthorizationError]),
  }),
] as const;

export const readScopes = {
  [methods.latexStatus]: AuthFilesystemReadScope,
} as const;

export const scopes = {
  // Tectonic ignores openin_any, so a document can read any file the server user can: only a
  // client that could already run a shell gets to compile.
  [methods.latexCompile]: AuthTerminalOperateScope,
} as const satisfies ForkRpcScopes<typeof rpcs, typeof readScopes>;
