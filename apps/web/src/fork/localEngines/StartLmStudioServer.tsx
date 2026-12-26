import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { T, useGT } from "gt-react";
import { PlayIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "../../components/ui/button";
import { Spinner } from "../../components/ui/spinner";
import { useAtomCommand } from "../../state/use-atom-command";
import { controlEngine, localEngines } from "./LocalEnginesSection";
import { offerLmStudioStart } from "./localEngines.logic";

/** "Use a local model": LM Studio is installed but its server is off, so offer `lms server start`. */
export function StartLmStudioServer(props: {
  readonly environmentId: EnvironmentId;
  readonly onStarted: () => void;
}) {
  const canManage = useAtomValue(controlEngine.permissionAtom(props.environmentId));
  return canManage ? <StartLmStudioOffer {...props} /> : null;
}

function StartLmStudioOffer({
  environmentId,
  onStarted,
}: {
  readonly environmentId: EnvironmentId;
  readonly onStarted: () => void;
}) {
  const gt = useGT();
  const listAtom = localEngines({ environmentId, input: {} });
  const engines = AsyncResult.getOrElse(useAtomValue(listAtom), () => null)?.engines;
  const refresh = useAtomRefresh(listAtom);
  const control = useAtomCommand(controlEngine, { reportFailure: false });
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!offerLmStudioStart(engines)) return null;

  const start = async () => {
    setStarting(true);
    setError(null);
    const result = await control({ environmentId, input: { kind: "lm-studio", action: "start" } });
    setStarting(false);
    refresh();
    if (result._tag === "Success") {
      onStarted();
      return;
    }
    const cause = squashAtomCommandFailure(result);
    setError(cause instanceof Error ? cause.message : gt`LM Studio did not start.`);
  };

  return (
    <div className="grid gap-1.5 rounded-lg border border-dashed p-2.5 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-muted-foreground">
          <T>LM Studio is installed, but its server is not running.</T>
        </span>
        <Button size="xs" variant="outline" disabled={starting} onClick={() => void start()}>
          {starting ? <Spinner className="size-3" /> : <PlayIcon className="size-3" aria-hidden />}
          <T>Start LM Studio server</T>
        </Button>
      </div>
      {error === null ? null : (
        <p role="alert" className="text-xs whitespace-pre-wrap text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}
