import type { ContextBreakdownCategory, ContextBreakdownPart } from "@t3tools/contracts/fork";

/** The order the turn context renders in, then what rides on the user's message. */
const ORDER: ReadonlyArray<ContextBreakdownCategory> = [
  "workingRules",
  "conductor",
  "botInstructions",
  "stateCard",
  "memory",
  "framing",
  "composerContexts",
  "attachments",
];

/**
 * Changes as the thread's latest turn starts and settles. The server rewrites the breakdown at
 * turn start; provider usage reports are no signal, since some providers send none.
 */
export function breakdownRevision(
  latestRun: { readonly runId: string; readonly status: string } | null,
): string {
  return latestRun === null ? "" : `${latestRun.runId}:${latestRun.status}`;
}

/** Rows in display order, and the characters CMDeck added. Bytes never mix into characters. */
export function summarizeContextBreakdown(parts: ReadonlyArray<ContextBreakdownPart>): {
  readonly rows: ReadonlyArray<ContextBreakdownPart>;
  readonly chars: number;
} {
  return {
    rows: parts.toSorted((a, b) => ORDER.indexOf(a.category) - ORDER.indexOf(b.category)),
    chars: parts
      .filter((part) => part.unit === "chars")
      .reduce((total, part) => total + part.size, 0),
  };
}
