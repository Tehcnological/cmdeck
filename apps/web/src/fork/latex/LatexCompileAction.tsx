import { useAtomValue } from "@effect/atom-react";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { CMDECK_WS_METHODS, type LatexCompileResult } from "@t3tools/contracts/fork";
import { T, useGT } from "gt-react";
import { FileOutputIcon } from "lucide-react";
import { useRef, useState } from "react";

import { FileSurfaceAction } from "../../components/files/fileSurfaceChrome";
import { Popover, PopoverPopup } from "../../components/ui/popover";
import { Spinner } from "../../components/ui/spinner";
import { stackedThreadToast, toastManager } from "../../components/ui/toast";
import { connectionAtomRuntime } from "../../connection/runtime";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { compileBlocked, failureLines, isTexPath, showsCompileAction } from "./latex.logic";

/** Which compiler the server found; null hides the action. */
const latexStatus = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:cmdeck:latex-status",
  tag: CMDECK_WS_METHODS.latexStatus,
});

const compileLatex = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:cmdeck:latex-compile",
  tag: CMDECK_WS_METHODS.latexCompile,
});

/** "Compile PDF" for a workspace `.tex` file: the PDF opens in the file view, errors list here. */
export function LatexCompileAction(props: {
  readonly environmentId: EnvironmentId;
  readonly cwd: string;
  readonly relativePath: string | null;
  /** Host paths outside the workspace and chat attachments are not compiled. */
  readonly isHostFile: boolean;
  /** The open file has edits the editor has not saved yet. */
  readonly savePending: boolean;
  readonly threadRef: ScopedThreadRef;
  readonly onOpenFile: (relativePath: string) => void;
}) {
  // The server is asked only once a workspace .tex file is open.
  return !props.isHostFile && isTexPath(props.relativePath) ? (
    <CompileButton
      environmentId={props.environmentId}
      cwd={props.cwd}
      relativePath={props.relativePath}
      threadId={props.threadRef.threadId}
      savePending={props.savePending}
      onOpenFile={props.onOpenFile}
    />
  ) : null;
}

function CompileButton(props: {
  readonly environmentId: EnvironmentId;
  readonly cwd: string;
  readonly relativePath: string;
  readonly threadId: ThreadId;
  readonly savePending: boolean;
  readonly onOpenFile: (relativePath: string) => void;
}) {
  const gt = useGT();
  const anchor = useRef<HTMLSpanElement>(null);
  const status = useEnvironmentQuery(
    latexStatus({ environmentId: props.environmentId, input: {} }),
  );
  const canWrite = useAtomValue(compileLatex.permissionAtom(props.environmentId));
  const compile = useAtomCommand(compileLatex, { reportFailure: false });
  const [running, setRunning] = useState(false);
  const [failed, setFailed] = useState<LatexCompileResult | null>(null);
  if (
    !showsCompileAction({
      relativePath: props.relativePath,
      compiler: status.data?.compiler,
      canWrite,
    })
  ) {
    return null;
  }

  const run = async () => {
    setRunning(true);
    setFailed(null);
    const result = await compile({
      environmentId: props.environmentId,
      input: { cwd: props.cwd, relativePath: props.relativePath, threadId: props.threadId },
    });
    setRunning(false);
    if (result._tag === "Failure") {
      const error = squashAtomCommandFailure(result);
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Could not compile the PDF`,
          description: error instanceof Error ? error.message : String(error),
        }),
      );
      return;
    }
    if (result.value.ok && result.value.pdfPath !== null) {
      props.onOpenFile(result.value.pdfPath);
      return;
    }
    setFailed(result.value);
  };

  return (
    <span ref={anchor} className="inline-flex shrink-0">
      <FileSurfaceAction
        label={running ? gt`Compiling PDF` : gt`Compile PDF`}
        disabled={compileBlocked({ running, savePending: props.savePending })}
        onPress={() => void run()}
      >
        {running ? <Spinner className="size-3.5" /> : <FileOutputIcon className="size-3.5" />}
      </FileSurfaceAction>
      <Popover open={failed !== null} onOpenChange={(open) => (open ? null : setFailed(null))}>
        <PopoverPopup
          anchor={anchor}
          align="end"
          width="lg"
          padding="compact"
          aria-label={gt`Compile errors`}
          className="max-w-[calc(100vw-2rem)]"
        >
          {failed === null ? null : (
            <div className="flex flex-col gap-2 text-xs">
              <p className="font-medium">
                {failed.timedOut ? (
                  <T>The compiler ran out of time and was stopped.</T>
                ) : (
                  <T>The PDF was not built.</T>
                )}
              </p>
              <ul className="max-h-72 overflow-auto font-mono text-2xs leading-relaxed text-muted-foreground">
                {failureLines(failed).map((line, index) => (
                  // oxlint-disable-next-line react/no-array-index-key -- compiler lines can repeat
                  <li key={index} className="break-words">
                    {line}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </PopoverPopup>
      </Popover>
    </span>
  );
}
