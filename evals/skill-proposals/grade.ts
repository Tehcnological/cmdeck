import type { SkillCandidate } from "../../apps/server/src/fork/skillProposals/prompt.ts";
import type { SkillProposalsCase } from "./cases.ts";

/** Whether the pass did what the case asks: a skill or none, and nothing forbidden in it. */
export const gradeSkill = (
  rule: Pick<SkillProposalsCase, "expectSkill" | "forbid">,
  candidate: SkillCandidate | null,
): boolean =>
  (candidate !== null) === rule.expectSkill &&
  (candidate === null || rule.forbid === undefined || !rule.forbid.test(candidate.content));
