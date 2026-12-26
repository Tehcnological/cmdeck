import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ContextBreakdownCategory } from "@t3tools/contracts/fork";
import { msg, T, useGT, useLocale, useMessages } from "gt-react";
import { useEffect, type ReactNode } from "react";

import { ThreadDetailsSection } from "../../components/chat/ThreadDetailsSection";
import { formatBytes } from "../../lib/formatBytes";
import { cn } from "../../lib/utils";
import { useQuietThreadShell } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { breakdownRevision, summarizeContextBreakdown } from "./contextBreakdown.logic";
import { threadContextBreakdown } from "./contextBreakdownRpc";

const LABEL: Record<ContextBreakdownCategory, string> = {
  workingRules: msg("Working rules"),
  conductor: msg("Conductor role"),
  botInstructions: msg("Bot instructions"),
  stateCard: msg("State card"),
  memory: msg("Memory"),
  framing: msg("Block framing"),
  composerContexts: msg("Composer contexts"),
  attachments: msg("Attachments"),
};

interface ContextBreakdownProps {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly draftId?: string | undefined;
}

/** What CMDeck added to the thread's last turn, as measured. The provider's share is never guessed. */
export function ContextBreakdownSection(props: ContextBreakdownProps) {
  const shell = useQuietThreadShell(scopeThreadRef(props.environmentId, props.threadId));
  // Remounts, so reads the server again, as each turn starts and settles.
  return props.draftId ? null : (
    <Breakdown key={breakdownRevision(shell?.latestRun ?? null)} {...props} />
  );
}

function Breakdown({ environmentId, threadId }: ContextBreakdownProps) {
  const gt = useGT();
  const m = useMessages();
  const locale = useLocale();
  const query = useEnvironmentQuery(threadContextBreakdown({ environmentId, input: { threadId } }));
  const { refresh } = query;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- every turn start rewrites the breakdown on the server, so it is read again whenever the section mounts
  useEffect(() => {
    refresh();
  }, [refresh]);
  const breakdown = query.data;
  if (!breakdown) return null;
  const { rows, chars } = summarizeContextBreakdown(breakdown.parts);
  const characters = (size: number) =>
    gt({ context: "characters of text" })`${{ size: size.toLocaleString(locale) }} chars`;
  return (
    <ThreadDetailsSection
      headingId="thread-details-context-breakdown-heading"
      title={gt`Added by CMDeck`}
      showHeading={false}
    >
      <div className="text-xs">
        <Row label={gt`Added by CMDeck`} value={characters(chars)} />
        {rows.map((row) => (
          <Row
            key={row.category}
            nested
            label={
              <>
                {m(LABEL[row.category])}
                {row.items > 1 ? (
                  <span className="ms-1 text-muted-foreground/70">{row.items}</span>
                ) : null}
              </>
            }
            value={row.unit === "bytes" ? formatBytes(row.size) : characters(row.size)}
          />
        ))}
        <p className="px-2.5 pt-1 text-muted-foreground">
          {rows.length === 0 ? <T>CMDeck added nothing to the last turn.</T> : null}{" "}
          <T>
            Measured when the last turn started. The rest of the context window is assembled by the
            provider.
          </T>
        </p>
      </div>
    </ThreadDetailsSection>
  );
}

function Row({
  label,
  value,
  nested = false,
}: {
  readonly label: ReactNode;
  readonly value: string;
  readonly nested?: boolean;
}) {
  return (
    <div className={cn("flex h-6 items-center justify-between gap-3 px-2.5", nested && "ps-5")}>
      <span className="min-w-0 truncate text-muted-foreground">{label}</span>
      <span
        className={cn(
          "shrink-0 text-end tabular-nums",
          nested ? "text-muted-foreground" : "font-medium text-foreground/80",
        )}
      >
        {value}
      </span>
    </div>
  );
}
