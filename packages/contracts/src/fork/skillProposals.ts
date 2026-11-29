import * as Schema from "effect/Schema";

import { IsoDateTime, ProjectId, ThreadId, TrimmedNonEmptyString } from "../baseSchemas.ts";
import { DecisionConsentSource } from "./decisions.ts";

/** The harness whose user skill folder an approved skill is written to. */
export const SkillTarget = Schema.Literals(["claude", "codex", "cursor"]);
export type SkillTarget = typeof SkillTarget.Type;

/**
 * `pending` waits for a person; `installed` is in a provider's skill folder; `archived` was moved
 * to CMDeck's archive (unused for 30 days, by hand, or replaced on approval) and can be restored;
 * `rejected` was declined and can be reopened.
 */
export const SkillProposalStatus = Schema.Literals([
  "pending",
  "installed",
  "archived",
  "rejected",
]);
export type SkillProposalStatus = typeof SkillProposalStatus.Type;

export const SkillProposal = Schema.Struct({
  id: TrimmedNonEmptyString,
  projectId: ProjectId,
  threadId: ThreadId,
  /** The skill folder's name, kebab case. */
  name: TrimmedNonEmptyString,
  description: Schema.String,
  /** The whole SKILL.md, redacted. */
  content: Schema.String,
  status: SkillProposalStatus,
  createdAt: IsoDateTime,
  target: Schema.NullOr(SkillTarget),
  /** The skill folder it was written to, while installed or archived. */
  path: Schema.NullOr(Schema.String),
  lastUsedAt: Schema.NullOr(IsoDateTime),
});
export type SkillProposal = typeof SkillProposal.Type;

export const SkillTargetFolder = Schema.Struct({ target: SkillTarget, path: Schema.String });
export type SkillTargetFolder = typeof SkillTargetFolder.Type;

export const SkillProposalsList = Schema.Struct({
  proposals: Schema.Array(SkillProposal),
  targets: Schema.Array(SkillTargetFolder),
});
export type SkillProposalsList = typeof SkillProposalsList.Type;

/** Opts one project in to skill proposals, or out with a null `source` (a decision consent). */
export const SkillProposalsProjectInput = Schema.Struct({
  projectId: ProjectId,
  source: Schema.NullOr(DecisionConsentSource),
});
export type SkillProposalsProjectInput = typeof SkillProposalsProjectInput.Type;

export const SkillProposalInput = Schema.Struct({ id: TrimmedNonEmptyString });
export type SkillProposalInput = typeof SkillProposalInput.Type;

export const SkillProposalApproveInput = Schema.Struct({
  id: TrimmedNonEmptyString,
  target: SkillTarget,
  /** Moves an existing skill folder of the same name to the archive first instead of refusing. */
  replace: Schema.optionalKey(Schema.Boolean),
});
export type SkillProposalApproveInput = typeof SkillProposalApproveInput.Type;

export class SkillProposalsError extends Schema.TaggedError<SkillProposalsError>()(
  "SkillProposalsError",
  {
    detail: Schema.String,
    /** A skill of this name already exists in the target folder; approving with `replace` moves it aside. */
    exists: Schema.optionalKey(Schema.Boolean),
    cause: Schema.optionalKey(Schema.Defect()),
  },
) {
  override get message(): string {
    return this.detail;
  }
}
