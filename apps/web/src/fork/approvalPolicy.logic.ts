import type { ApprovalPolicyRules } from "@t3tools/contracts";

export type ApprovalRuleList = "protectedPaths" | "denyCommands" | "denyTools";

export const formatRuleLines = (rules: ReadonlyArray<string>) => rules.join("\n");

/** One rule per line, trimmed, without blank lines or repeats. */
export function parseRuleLines(text: string): ReadonlyArray<string> {
  return [
    ...new Set(
      text
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line !== ""),
    ),
  ];
}

const compiles = (pattern: string) => {
  try {
    return new RegExp(pattern, "iu") instanceof RegExp;
  } catch {
    return false;
  }
};

/** Patterns the server cannot compile (it uses the `iu` flags); while one is saved every command is declined. */
export const invalidCommandPatterns = (patterns: ReadonlyArray<string>): ReadonlyArray<string> =>
  patterns.filter((pattern) => !compiles(pattern));

export const sameRuleLines = (a: ReadonlyArray<string>, b: ReadonlyArray<string>) =>
  a.length === b.length && a.every((rule, index) => rule === b[index]);

/**
 * The full rule set with one list replaced. The patch schema fills a missing list with `[]`, so a
 * patch carrying only the edited list would clear the others.
 */
export const withRuleList = (
  rules: ApprovalPolicyRules,
  list: ApprovalRuleList,
  value: ReadonlyArray<string>,
): ApprovalPolicyRules => ({ ...rules, [list]: value });
