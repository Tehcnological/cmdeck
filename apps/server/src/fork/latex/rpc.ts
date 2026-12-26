import { CMDECK_WS_METHODS, type ForkRpcModuleHandlers, LatexError } from "@t3tools/contracts/fork";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import { LatexCompiler } from "./LatexCompiler.ts";

export const handlers = Effect.gen(function* () {
  const latex = yield* Effect.serviceOption(LatexCompiler);
  return {
    // Without the service there is no compiler, which hides the action.
    [CMDECK_WS_METHODS.latexStatus]: () =>
      Option.isSome(latex) ? latex.value.status : Effect.succeed({ compiler: null }),
    [CMDECK_WS_METHODS.latexCompile]: (input) =>
      Option.isSome(latex)
        ? latex.value.compile(input)
        : Effect.fail(new LatexError({ detail: "LaTeX compile is not available on this server." })),
  } satisfies ForkRpcModuleHandlers<"latex">;
});
