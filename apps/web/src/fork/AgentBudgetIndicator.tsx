import { useAtomValue } from "@effect/atom-react";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import {
  countLiveSubagents,
  type DraftSubagentCap,
  SUBAGENT_CAP_TAG_PREFIX,
  subagentCapTag,
  subagentCapTags,
  threadReviewRounds,
  threadSubagentCap,
  withDraftSubagentCap,
} from "@t3tools/contracts/fork";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { T, useGT } from "gt-react";
import { BotIcon, MessageSquareCodeIcon } from "lucide-react";

import { Button } from "../components/ui/button";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuTrigger,
} from "../components/ui/menu";
import { useEnvironmentSettings } from "../hooks/useSettings";
import { useQuietThreadProjection } from "../state/entities";
import { useEnvironmentScope } from "../state/session";
import { threadEnvironment } from "../state/threads";
import { useAtomCommand } from "../state/use-atom-command";
import { useOrchestrationCommand } from "../state/use-orchestration-command";
import { useCanWriteAccessGatedSettings } from "./accessGatedSettings";
import {
  draftSubagentCapQuery,
  noteDraftSubagentCapChanged,
  setDraftSubagentCap,
} from "./agentDiscipline";

const CAP_CHOICES = ["0", "1", "2", "3", "4", "6", "8"] as const;

/**
 * Header counts for CMDeck's agent budget: subagents running against the cap and PR review bot
 * rounds against theirs. The menu sets this thread's own subagent cap through a thread tag; a
 * new-thread draft has no thread yet, so the server holds its pick until the thread exists.
 */
export function AgentBudgetIndicator({
  threadRef,
  draft = false,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly draft?: boolean;
}) {
  const discipline = useEnvironmentSettings(
    threadRef.environmentId,
    (settings) => settings.cmdeck.agentDiscipline,
  );
  if (!discipline.enabled) return null;
  return <AgentBudgetIndicatorBody threadRef={threadRef} draft={draft} />;
}

function AgentBudgetIndicatorBody({
  threadRef,
  draft,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly draft: boolean;
}) {
  const gt = useGT();
  const discipline = useEnvironmentSettings(
    threadRef.environmentId,
    (settings) => settings.cmdeck.agentDiscipline,
  );
  const projection = useQuietThreadProjection(threadRef)?.projection;
  const canOperate = useEnvironmentScope(threadRef.environmentId, AuthOrchestrationOperateScope);
  // The server asks for the agentDiscipline setting's scopes to change a cap tag.
  const canSetCap = useCanWriteAccessGatedSettings(threadRef.environmentId) && canOperate;
  const setTag = useOrchestrationCommand(threadEnvironment.setTag, { label: "set subagent cap" });
  const setDraftCap = useAtomCommand(setDraftSubagentCap);
  const draftCap = AsyncResult.getOrElse(
    useAtomValue(
      draftSubagentCapQuery({
        environmentId: threadRef.environmentId,
        input: { threadId: threadRef.threadId },
      }),
    ),
    () => ({ cap: null }),
  ).cap;
  if (!draft && projection === undefined) return null;

  const threadTags = projection?.thread.tags ?? [];
  const tags = withDraftSubagentCap(threadTags, draftCap);
  const cap = threadSubagentCap(discipline, tags);
  const running = countLiveSubagents(projection?.subagents ?? []);
  const rounds = threadReviewRounds(projection?.thread.pullRequests);
  const reviewCap = discipline.reviewRoundCap;
  const override = subagentCapTags(tags).at(-1)?.slice(SUBAGENT_CAP_TAG_PREFIX.length);

  const saveDraftCap = async (next: DraftSubagentCap) => {
    await setDraftCap({
      environmentId: threadRef.environmentId,
      input: { threadId: threadRef.threadId, cap: next },
    });
    noteDraftSubagentCapChanged(threadRef.environmentId, threadRef.threadId);
  };

  const chooseCap = async (value: string) => {
    const pick: DraftSubagentCap =
      value === "default" ? null : value === "off" ? "off" : Number(value);
    // Before its thread exists, the server keeps the pick so the first turn runs under it.
    if (draft) return saveDraftCap(pick);
    // A draft's pick would come back once the thread's own tags are cleared.
    if (draftCap !== null) await saveDraftCap(null);
    const next = pick === null ? null : subagentCapTag(pick);
    const input = { threadId: threadRef.threadId };
    for (const tag of subagentCapTags(threadTags)) {
      if (tag === next) continue;
      await setTag({
        environmentId: threadRef.environmentId,
        input: { ...input, tag, tagged: false },
      });
    }
    if (next !== null && !threadTags.includes(next)) {
      await setTag({
        environmentId: threadRef.environmentId,
        input: { ...input, tag: next, tagged: true },
      });
    }
  };

  const capLabel = cap === null ? "∞" : String(cap);
  const overCap = cap !== null && running > cap;
  const summary = gt`Subagents running: ${{ running }} of ${{ cap: cap === null ? gt`no cap` : cap }}. Review bot rounds: ${{ rounds }} of ${{ reviewCap: reviewCap === 0 ? gt`no cap` : reviewCap }}.`;

  return (
    <Menu>
      <MenuTrigger
        render={
          <Button
            size="xs"
            variant="ghost-muted"
            className="shrink-0"
            disabled={!canSetCap}
            aria-label={summary}
            title={summary}
          />
        }
      >
        <span className="flex items-center gap-2 tabular-nums">
          <span
            className={overCap ? "flex items-center gap-1 text-warning" : "flex items-center gap-1"}
          >
            <BotIcon aria-hidden className="size-3.5" />
            {running}/{capLabel}
          </span>
          {rounds > 0 ? (
            <span
              className={
                reviewCap !== 0 && rounds > reviewCap
                  ? "flex items-center gap-1 text-warning"
                  : "flex items-center gap-1"
              }
            >
              <MessageSquareCodeIcon aria-hidden className="size-3.5" />
              {rounds}/{reviewCap === 0 ? "∞" : reviewCap}
            </span>
          ) : null}
        </span>
      </MenuTrigger>
      <MenuPopup align="end">
        <MenuGroup>
          <MenuGroupLabel>
            <T>Subagents at once in this thread</T>
          </MenuGroupLabel>
          <MenuRadioGroup value={override ?? "default"} onValueChange={(value) => chooseCap(value)}>
            <MenuRadioItem value="default" closeOnClick>
              {gt`Default (${{ cap: discipline.subagentCap }})`}
            </MenuRadioItem>
            {CAP_CHOICES.map((choice) => (
              <MenuRadioItem key={choice} value={choice} closeOnClick>
                {choice}
              </MenuRadioItem>
            ))}
            <MenuRadioItem value="off" closeOnClick>
              <T>No cap</T>
            </MenuRadioItem>
          </MenuRadioGroup>
        </MenuGroup>
      </MenuPopup>
    </Menu>
  );
}
