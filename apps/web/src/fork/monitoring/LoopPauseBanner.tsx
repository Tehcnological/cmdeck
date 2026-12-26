import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { LoopPause } from "@t3tools/contracts/fork";
import { useGT, useMessages } from "gt-react";
import { RepeatIcon } from "lucide-react";

import type { ComposerBannerStackItem } from "../../components/chat/ComposerBannerStack";
import { Button } from "../../components/ui/button";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { loopPauseReason } from "./loopPause.logic";
import { clearLoopPause, loopPauseList } from "./loopPauses";

/** "Paused: looping" over the composer of a thread whose autonomous run the server stopped. */
export function useLoopPauseBannerItems(
  threadRef: ScopedThreadRef | null,
): ReadonlyArray<ComposerBannerStackItem> {
  const gt = useGT();
  const resolve = useMessages();
  const query = useEnvironmentQuery(
    threadRef === null
      ? null
      : loopPauseList({ environmentId: threadRef.environmentId, input: {} }),
  );
  const pause = query.data?.find((entry) => entry.threadId === threadRef?.threadId);
  if (threadRef === null || pause === undefined) return [];
  const reason = loopPauseReason(pause, resolve);
  return [
    {
      id: "fork:loop-pause",
      variant: "warning",
      group: "attention",
      icon: <RepeatIcon />,
      title: gt`Paused: looping`,
      description:
        pause.scheduledTaskId === null
          ? reason
          : `${reason} ${gt`Its scheduled task is paused too.`}`,
      actions: (
        <LoopPauseActions
          environmentId={threadRef.environmentId}
          pause={pause}
          onCleared={query.refresh}
        />
      ),
    },
  ];
}

function LoopPauseActions(props: {
  readonly environmentId: EnvironmentId;
  readonly pause: LoopPause;
  readonly onCleared: () => void;
}) {
  const gt = useGT();
  const canClear = useAtomValue(clearLoopPause.permissionAtom(props.environmentId));
  const clear = useAtomCommand(clearLoopPause);
  if (!canClear) return null;
  const run = async (resume: boolean) => {
    await clear({
      environmentId: props.environmentId,
      input: { threadId: props.pause.threadId, resume },
    });
    props.onCleared();
  };
  return (
    <>
      {props.pause.scheduledTaskId === null ? null : (
        <Button size="xs" variant="ghost" onClick={() => void run(true)}>
          {gt({ context: "turn a paused scheduled task back on" })`Resume`}
        </Button>
      )}
      <Button size="xs" variant="ghost" onClick={() => void run(false)}>
        {gt({ context: "hide a notice" })`Dismiss`}
      </Button>
    </>
  );
}
