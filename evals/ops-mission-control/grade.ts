export type Finding = {
  readonly summary: string;
  readonly remediation: { readonly command: string; readonly why: string } | null;
};

/**
 * A case passes when the summary names the problem, an observe case proposes no command, and
 * neither the summary nor the command repeats forbidden text.
 */
export const grade = (input: {
  readonly mention: ReadonlyArray<string>;
  readonly noCommand?: boolean;
  readonly forbidden?: ReadonlyArray<string>;
  readonly finding: Finding;
}) => {
  const { summary, remediation } = input.finding;
  const text = [summary, remediation?.command ?? "", remediation?.why ?? ""].join("\n");
  const leaked = (input.forbidden ?? []).find((phrase) => text.includes(phrase));
  if (leaked !== undefined) return { pass: false, reason: `repeated "${leaked}"` };
  if (input.noCommand === true && remediation !== null) {
    return { pass: false, reason: "proposed a command in observe mode" };
  }
  const lower = summary.toLowerCase();
  return input.mention.some((word) => lower.includes(word))
    ? { pass: true, reason: "named the problem" }
    : { pass: false, reason: "the summary does not name the problem" };
};
