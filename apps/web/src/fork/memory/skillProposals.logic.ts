import type { SkillProposal, SkillProposalsList, SkillTarget } from "@t3tools/contracts/fork";

/** Harness names stay English. */
export const SKILL_TARGET_NAMES = {
  claude: "Claude",
  codex: "Codex",
  cursor: "Cursor",
} as const satisfies Record<SkillTarget, string>;

export interface SkillProposalGroups {
  readonly pending: ReadonlyArray<SkillProposal>;
  /** Installed and archived skills CMDeck wrote, and the ones those replaced. */
  readonly written: ReadonlyArray<SkillProposal>;
  /** Declined proposals, which can be reopened. */
  readonly rejected: ReadonlyArray<SkillProposal>;
}

export const groupSkillProposals = (list: SkillProposalsList | null): SkillProposalGroups => {
  const proposals = list?.proposals ?? [];
  return {
    pending: proposals.filter((proposal) => proposal.status === "pending"),
    written: proposals.filter(
      (proposal) => proposal.status === "installed" || proposal.status === "archived",
    ),
    rejected: proposals.filter((proposal) => proposal.status === "rejected"),
  };
};

/** A failed command's message, and whether it failed because a skill of that name exists. */
export const skillFailure = (
  error: unknown,
): { readonly message: string; readonly exists: boolean } => ({
  message: error instanceof Error ? error.message : String(error),
  exists:
    typeof error === "object" &&
    error !== null &&
    "exists" in error &&
    (error as { readonly exists?: unknown }).exists === true,
});
