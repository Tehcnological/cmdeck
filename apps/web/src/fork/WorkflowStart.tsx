import { useAtom, useAtomValue } from "@effect/atom-react";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { PlayIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "../components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../components/ui/dialog";
import { Label } from "../components/ui/label";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../components/ui/select";
import { Textarea } from "../components/ui/textarea";
import { randomUUID } from "../lib/utils";
import { useEnvironmentQuery } from "../state/query";
import { serverEnvironment } from "../state/server";
import { useAtomCommand } from "../state/use-atom-command";
import { parseWorkflowInput, startWorkflow, workflowStartOpenAtom } from "./workflowStartCommand";

/** Starts a run by hand, as `t3_workflow_start` and `cmdeck workflow start` do. */
export function WorkflowStart({
  environmentId,
  file,
  onStarted,
}: {
  readonly environmentId: EnvironmentId;
  /** The definition file open on the page: what it defines is picked first. */
  readonly file: string | null;
  readonly onStarted: (runId: string) => void;
}) {
  const canStart = useAtomValue(startWorkflow.permissionAtom(environmentId));
  const [open, setOpen] = useAtom(workflowStartOpenAtom);
  if (!canStart) return null;
  return (
    <>
      <Button size="sm" variant="outline" onClick={() => setOpen(true)}>
        <PlayIcon />
        <T context="verb, start a workflow run">Start</T>
      </Button>
      {open ? (
        <StartDialog
          environmentId={environmentId}
          file={file}
          onClose={() => setOpen(false)}
          onStarted={(runId) => {
            setOpen(false);
            onStarted(runId);
          }}
        />
      ) : null}
    </>
  );
}

function StartDialog({
  environmentId,
  file,
  onClose,
  onStarted,
}: {
  readonly environmentId: EnvironmentId;
  readonly file: string | null;
  readonly onClose: () => void;
  readonly onStarted: (runId: string) => void;
}) {
  const gt = useGT();
  const live = useEnvironmentQuery(serverEnvironment.workflowsLive({ environmentId, input: {} }));
  const start = useAtomCommand(startWorkflow, { reportFailure: false });
  const definitions = useEnvironmentQuery(
    file === null ? null : serverEnvironment.workflowDefinition({ environmentId, input: {} }),
  );
  const names = live.data?.workflows.map((workflow) => workflow.name) ?? [];
  const preferred =
    definitions.data?.files
      .find((candidate) => candidate.name === file)
      ?.workflows.map((tag) => tag.replace(/@\d+$/, ""))
      .find((name) => names.includes(name)) ?? null;
  const [picked, setPicked] = useState<string | null>(null);
  const workflow = picked ?? preferred ?? names[0] ?? null;
  const [text, setText] = useState("{}");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const parsed = parseWorkflowInput(text);

  const submit = async () => {
    if (workflow === null || parsed === null) return;
    setBusy(true);
    const result = await start({
      environmentId,
      input: {
        workflow,
        input: parsed.input,
        // A new run each time; `busy` keeps a double click from starting two.
        idempotencyKey: `settings-${randomUUID()}`,
      },
    });
    setBusy(false);
    if (result._tag === "Failure") {
      if (isAtomCommandInterrupted(result)) return;
      const failure = squashAtomCommandFailure(result);
      return setError(failure instanceof Error ? failure.message : String(failure));
    }
    onStarted(result.value.runId);
  };

  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <DialogPopup className="max-w-xl">
        <DialogHeader>
          <DialogTitle>{gt("Start a workflow run")}</DialogTitle>
          <DialogDescription>
            {gt(
              "The input is the run's payload, as JSON. The server checks it against the workflow before the run starts.",
            )}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="space-y-4">
            {names.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                <T>This server has no workflows yet. Add one under Definitions.</T>
              </p>
            ) : (
              <div className="space-y-1.5">
                <Label htmlFor="workflow-start-name">
                  <T context="a workflow to start">Workflow</T>
                </Label>
                <Select value={workflow} onValueChange={(value) => setPicked(value)}>
                  <SelectTrigger size="sm" id="workflow-start-name">
                    <SelectValue>{workflow}</SelectValue>
                  </SelectTrigger>
                  <SelectPopup>
                    {names.map((name) => (
                      <SelectItem key={name} value={name}>
                        {name}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              </div>
            )}
            <div className="space-y-1.5">
              <Label htmlFor="workflow-start-input">
                <T context="a workflow run's payload">Input</T>
              </Label>
              <Textarea
                id="workflow-start-input"
                size="sm"
                rows={8}
                spellCheck={false}
                value={text}
                onChange={(event) => setText(event.target.value)}
              />
            </div>
            {parsed === null ? (
              <p className="text-sm text-destructive">{gt("The input is not valid JSON.")}</p>
            ) : null}
            {error === null ? null : (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            )}
          </div>
        </DialogPanel>
        <DialogFooter>
          <DialogClose render={<Button variant="outline" size="sm" />}>
            <T>Cancel</T>
          </DialogClose>
          <Button
            size="sm"
            disabled={busy || workflow === null || parsed === null}
            onClick={() => void submit()}
          >
            <T context="verb, start a workflow run">Start</T>
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
