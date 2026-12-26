import {
  CMDECK_WS_METHODS,
  DecisionsError,
  type ForkRpcModuleHandlers,
  SkillProposalsError,
} from "@t3tools/contracts/fork";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import { SkillProposals } from "./SkillProposals.ts";

export const handlers = Effect.gen(function* () {
  const service = yield* Effect.serviceOption(SkillProposals);
  const missing = new SkillProposalsError({ detail: "Skill proposals are not available." });
  const use = <A, E>(run: (skills: SkillProposals["Service"]) => Effect.Effect<A, E>) =>
    Option.isSome(service) ? run(service.value) : Effect.fail(missing);
  return {
    [CMDECK_WS_METHODS.skillProposalsList]: () => use((skills) => skills.list),
    [CMDECK_WS_METHODS.skillProposalsSetProject]: (input) =>
      Option.isSome(service)
        ? service.value.setProject(input)
        : Effect.fail(new DecisionsError({ detail: "Skill proposals are not available." })),
    [CMDECK_WS_METHODS.skillProposalsApprove]: (input) => use((skills) => skills.approve(input)),
    [CMDECK_WS_METHODS.skillProposalsReject]: ({ id }) => use((skills) => skills.reject(id)),
    [CMDECK_WS_METHODS.skillProposalsReopen]: ({ id }) => use((skills) => skills.reopen(id)),
    [CMDECK_WS_METHODS.skillProposalsArchive]: ({ id }) => use((skills) => skills.archive(id)),
    [CMDECK_WS_METHODS.skillProposalsRestore]: ({ id }) => use((skills) => skills.restore(id)),
  } satisfies ForkRpcModuleHandlers<"skillProposals">;
});
