import { useAtomValue } from "@effect/atom-react";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { T, useGT } from "gt-react";
import { ListChecksIcon, SquareCheckIcon, SquareIcon } from "lucide-react";
import { useState } from "react";

import { ComposerControl, ComposerControlIcon } from "../components/chat/ComposerControl";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../components/ui/tooltip";
import { useQuietThreadShell } from "../state/entities";
import { useAtomCommand } from "../state/use-atom-command";
import { openForkPanel } from "./panels";
import { noteConductorChanged, setConductor, workLedgerQuery } from "./workLedger";

/**
 * New-session composer checkbox shortcut for starting a draft thread directly in Conductor mode
 * without opening the right sidebar. Hidden once the thread exists on the server.
 */
export function ConductorDraftToggle({
  threadRef,
  isServerThread,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly isServerThread: boolean;
}) {
  if (isServerThread) return null;
  return <ConductorDraftToggleBody threadRef={threadRef} />;
}

function ConductorDraftToggleBody({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  const gt = useGT();
  const { environmentId, threadId } = threadRef;
  const canChange = useAtomValue(setConductor.permissionAtom(environmentId));
  const change = useAtomCommand(setConductor);
  const query = workLedgerQuery({
    environmentId,
    input: { threadId, revision: "idle:" },
  });
  const result = useAtomValue(query);
  const ledger = AsyncResult.getOrElse(result, () => null);
  const [busy, setBusy] = useState(false);

  if (!canChange) return null;
  const conductor = ledger?.conductor === true;

  const toggle = () => {
    setBusy(true);
    void change({ environmentId, input: { threadId, conductor: !conductor } })
      .then(
        () => {
          noteConductorChanged(threadRef);
        },
        () => undefined,
      )
      .finally(() => {
        setBusy(false);
      });
  };

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <ComposerControl
            size="xs"
            disabled={busy}
            aria-pressed={conductor}
            aria-label={
              conductor
                ? gt`Conductor mode enabled for this new session`
                : gt`Start this new session in Conductor mode`
            }
            onClick={() => void toggle()}
          />
        }
      >
        <ComposerControlIcon icon={conductor ? SquareCheckIcon : SquareIcon} size="xs" />
        <span data-composer-control-label>
          <T>Conductor</T>
        </span>
      </TooltipTrigger>
      <TooltipPopup side="top">
        {conductor
          ? gt`Conductor mode is on for this new session. Click to turn off.`
          : gt`Start this new session in Conductor mode to coordinate work items and workers.`}
      </TooltipPopup>
    </Tooltip>
  );
}

/**
 * Header indicator shown directly left of the subagent cap whenever Conductor mode is active
 * on the current thread (draft or live). Clicking opens the Work Ledger panel.
 */
export function ConductorIndicator({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  const gt = useGT();
  const { environmentId, threadId } = threadRef;
  const shell = useQuietThreadShell(threadRef);
  const runtime = shell?.runtime;
  const query = workLedgerQuery({
    environmentId,
    input: { threadId, revision: `${runtime?.status ?? "idle"}:${runtime?.activeRunId ?? ""}` },
  });
  const ledger = AsyncResult.getOrElse(useAtomValue(query), () => null);
  if (ledger?.conductor !== true) return null;

  const openCount = ledger.items.filter((item) => item.state === "open").length;
  const label =
    openCount > 0
      ? gt`Conductor mode is on (${{ count: openCount }} open). Open Work Ledger.`
      : gt`Conductor mode is on. Open Work Ledger.`;

  return (
    <Button
      size="xs"
      variant="ghost-muted"
      className="shrink-0"
      aria-label={label}
      title={label}
      onClick={() => openForkPanel(threadRef, "work-ledger")}
    >
      <Badge variant="info" size="sm">
        <ListChecksIcon aria-hidden className="size-3" />
        <T>Conductor</T>
        {openCount > 0 ? <span className="tabular-nums">{openCount}</span> : null}
      </Badge>
    </Button>
  );
}
