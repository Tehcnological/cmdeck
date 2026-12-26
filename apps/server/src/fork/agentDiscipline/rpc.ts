import {
  AgentDisciplineError,
  CMDECK_WS_METHODS,
  type ForkRpcModuleHandlers,
} from "@t3tools/contracts/fork";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as AgentDiscipline from "./AgentDiscipline.ts";

export const handlers = Effect.gen(function* () {
  const discipline = yield* Effect.serviceOption(AgentDiscipline.AgentDiscipline);
  const unavailable = Effect.fail(
    new AgentDisciplineError({ reason: "Agent discipline is not available." }),
  );
  return {
    [CMDECK_WS_METHODS.agentDisciplineDraftCap]: (input) =>
      Option.isSome(discipline)
        ? discipline.value.draftCap(input.threadId).pipe(Effect.map((cap) => ({ cap })))
        : unavailable,
    [CMDECK_WS_METHODS.agentDisciplineSetDraftCap]: (input) =>
      Option.isSome(discipline)
        ? discipline.value.setDraftCap(input.threadId, input.cap)
        : unavailable,
  } satisfies ForkRpcModuleHandlers<"agentDiscipline">;
});
