import type { ContextWindowSnapshot } from "@t3tools/client-runtime/state/context-window";
import type { ContextBreakdownCategory, EnvironmentId, ThreadId } from "@t3tools/contracts";
import { msg, T, useGT, useLocale, useMessages } from "gt-react";
import { useEffect, type ReactNode } from "react";

import { ThreadDetailsSection } from "../../components/chat/ThreadDetailsSection";
import { formatBytes } from "../../lib/formatBytes";
import { cn } from "../../lib/utils";
import { useEnvironmentQuery } from "../../state/query";
import { summarizeContextBreakdown } from "./contextBreakdown.logic";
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
  readonly usage: { readonly contextWindow: ContextWindowSnapshot | null };
}

/** What CMDeck added to the thread's last turn, as measured. The provider's share is never guessed. */
export function ContextBreakdownSection(props: ContextBreakdownProps) {
  // A new usage report means a new turn started, so the remount reads the server again.
  return props.draftId ? null : <Breakdown key={props.usage.contextWindow?.updatedAt} {...props} />;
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
    gt("{size} chars", { size: size.toLocaleString(locale), $context: "characters of text" });
  return (
    <ThreadDetailsSection
      headingId="thread-details-context-breakdown-heading"
      title={gt("Added by CMDeck")}
      showHeading={false}
    >
      <div className="text-xs">
        <Row label={gt("Added by CMDeck")} value={characters(chars)} />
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
