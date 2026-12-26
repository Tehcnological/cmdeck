import { type SkillProposal, SkillProposalStatus, SkillTarget } from "@t3tools/contracts/fork";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as McpSchema from "effect/ai/McpSchema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";

import type { toolkitRegistration } from "../../mcp/McpHttpServer.ts";
import * as McpInvocationContext from "../../mcp/McpInvocationContext.ts";
import * as McpToolAccess from "../../mcp/McpToolAccess.ts";
import * as ThreadManagementService from "../../orchestration-v2/ThreadManagementService.ts";
import { MENTION } from "../../scheduledTasks/webhookTemplate.ts";
import { SkillProposals } from "./SkillProposals.ts";

const shared = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
};

const Entry = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  description: Schema.String,
  status: SkillProposalStatus,
  target: Schema.NullOr(SkillTarget),
  lastUsedAt: Schema.NullOr(Schema.String),
});

const Id = Schema.Struct({
  id: Schema.String.check(Schema.isMinLength(1)).annotate({
    description: "The id skill_proposals_list shows.",
  }),
});

const ListTool = Tool.make("skill_proposals_list", {
  ...shared,
  description:
    "List the skills CMDeck proposed from earlier sessions (pending, waiting for the user's approval, or rejected) and the ones it installed or archived. Only the user approves a proposal, in CMDeck's Memory settings.",
  success: Schema.Struct({ skills: Schema.Array(Entry) }),
})
  .annotate(Tool.Title, "List skill proposals")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const RejectTool = Tool.make("skill_proposal_reject", {
  ...shared,
  description:
    "Decline a pending skill proposal when the user asks. It is kept, never deleted; skill_proposal_reopen brings it back.",
  parameters: Id,
  success: Entry,
})
  .annotate(Tool.Title, "Reject skill proposal")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const ReopenTool = Tool.make("skill_proposal_reopen", {
  ...shared,
  description:
    "Put a rejected skill proposal back with the pending ones when the user changes their mind, so they can approve it in CMDeck's Memory settings.",
  parameters: Id,
  success: Entry,
})
  .annotate(Tool.Title, "Reopen skill proposal")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const ArchiveTool = Tool.make("skill_archive", {
  ...shared,
  description:
    "Move an installed skill CMDeck wrote out of the harness's skill folder into CMDeck's archive when the user asks. skill_restore puts it back.",
  parameters: Id,
  success: Entry,
})
  .annotate(Tool.Title, "Archive skill")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const RestoreTool = Tool.make("skill_restore", {
  ...shared,
  description:
    "Move an archived skill back into the harness skill folder it was installed in, when the user asks.",
  parameters: Id,
  success: Entry,
})
  .annotate(Tool.Title, "Restore skill")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

// Approving is deliberately not a tool: it is the person's consent to write a model-made skill
// into their home folder, so an agent approving its own proposal would bypass it.
export const toolkit = Toolkit.make(ListTool, RejectTool, ReopenTool, ArchiveTool, RestoreTool);

// Model-made text goes back to a model: mentions must not reach a provider CLI's parser.
const entry = (skill: SkillProposal) => ({
  id: skill.id,
  name: skill.name,
  description: skill.description.replace(MENTION, "$&⁠"),
  status: skill.status,
  target: skill.target,
  lastUsedAt: skill.lastUsedAt,
});

export const layer = McpToolAccess.toLayer(
  toolkit,
  Effect.gen(function* () {
    const service = yield* Effect.serviceOption(SkillProposals);
    const use = <A>(
      run: (skills: SkillProposals["Service"]) => Effect.Effect<A, { readonly message: string }>,
    ) =>
      Option.isNone(service)
        ? Effect.fail(
            new OrchestratorMcpFailure({
              code: "capability_denied",
              message: "Skill proposals are not available on this server.",
            }),
          )
        : run(service.value).pipe(
            Effect.mapError(
              (error) =>
                new OrchestratorMcpFailure({ code: "invalid_request", message: error.message }),
            ),
          );
    return {
      skill_proposals_list: McpToolAccess.readsAsCaller(() =>
        use((skills) => skills.list).pipe(
          Effect.map(({ proposals }) => ({ skills: proposals.map(entry) })),
        ),
      ),
      // Each moves files in the user's home: only a full-access caller that is not a link's work.
      skill_proposal_reject: McpToolAccess.writesEnvironment(({ id }) =>
        use((skills) => skills.reject(id)).pipe(Effect.map(entry)),
      ),
      skill_proposal_reopen: McpToolAccess.writesEnvironment(({ id }) =>
        use((skills) => skills.reopen(id)).pipe(Effect.map(entry)),
      ),
      skill_archive: McpToolAccess.writesEnvironment(({ id }) =>
        use((skills) => skills.archive(id)).pipe(Effect.map(entry)),
      ),
      skill_restore: McpToolAccess.writesEnvironment(({ id }) =>
        use((skills) => skills.restore(id)).pipe(Effect.map(entry)),
      ),
    } satisfies McpToolAccess.Handlers<typeof toolkit.tools>;
  }),
);

export const register = (registration: typeof toolkitRegistration) => registration(toolkit, layer);
