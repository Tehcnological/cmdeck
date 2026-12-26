import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ThreadLearningBlock } from "@t3tools/contracts/fork";
import { T, useGT, plural, part } from "gt-react";
import { useState } from "react";

import { RelativeTime } from "../../components/RelativeTime";
import { SettingsRow, SettingsSection } from "../../components/settings/settingsLayout";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../../components/ui/dialog";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../components/ui/tooltip";
import { useQuietThreadShell } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { blockedByParent, forgetAction } from "./forgetThreadMemory.logic";
import { clearForgetRequest, useForgetRequested } from "./forgetThreadRequest";
import {
  forgetThreadMemory,
  refreshThreadMemory,
  threadForgetPreview,
  unblockThreadLearning,
} from "./memoryRpc";

const failureText = (result: {
  readonly cause: Parameters<typeof squashAtomCommandFailure>[0]["cause"];
}) => {
  const error = squashAtomCommandFailure(result);
  return error instanceof Error ? error.message : null;
};

/** The thread's title, or null for a thread this client does not know (deleted or not loaded). */
function useThreadTitle(environmentId: EnvironmentId, threadId: ThreadId): string | null {
  return useQuietThreadShell(scopeThreadRef(environmentId, threadId))?.title ?? null;
}

/**
 * NEW-B01: a dry-run list of every memory the thread taught, then one delete that also stops the
 * thread learning. The delete names the previewed ids, so the server refuses if they changed.
 */
export function ForgetThreadMemoryDialog(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly onClose: (changed: boolean) => void;
}) {
  const gt = useGT();
  const { environmentId, threadId } = props;
  const title = useThreadTitle(environmentId, threadId);
  const query = useEnvironmentQuery(threadForgetPreview({ environmentId, input: { threadId } }));
  const canForget = useAtomValue(forgetThreadMemory.permissionAtom(environmentId));
  const forget = useAtomCommand(forgetThreadMemory, { reportFailure: false });
  const [applyError, setApplyError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const preview = query.data;
  const action = preview === null ? null : forgetAction(preview, threadId);
  const error = applyError ?? query.error;

  const run = async () => {
    if (preview === null) return;
    setBusy(true);
    const outcome = await forget({
      environmentId,
      input: { threadId, itemIds: preview.items.map((item) => item.id) },
    });
    setBusy(false);
    if (outcome._tag === "Failure") {
      setApplyError(failureText(outcome));
      // A refused delete usually means the thread taught something since: show the new list.
      query.refresh();
      return;
    }
    refreshThreadMemory(environmentId, threadId);
    props.onClose(true);
  };

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : props.onClose(false))}>
      <DialogPopup className="max-h-[85dvh] sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>
            <T>Forget memories from this thread</T>
          </DialogTitle>
          <DialogDescription>
            <T>
              Deletes every memory this thread saved or proposed, in any scope, with its history.
              The thread and threads forked from it then save nothing new until you allow it again.
              Deleted memories cannot be restored.
            </T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="space-y-3">
            {title === null ? null : <p className="truncate font-medium text-sm">{title}</p>}
            {error === null ? null : <p className="text-destructive text-sm">{error}</p>}
            {preview === null ? null : preview.items.length === 0 ? (
              <p className="text-muted-foreground text-sm">
                {action?.kind === "none" ? (
                  <T>Nothing saved came from this thread, and it already saves nothing new.</T>
                ) : (
                  <T>
                    Nothing saved came from this thread. You can still stop it saving new memory.
                  </T>
                )}
              </p>
            ) : (
              <>
                <p className="text-sm">
                  {gt`${plural({ count: preview.items.length }, { one: part`${{ count: preview.items.length }} memory will be deleted:`, other: part`${{ count: preview.items.length }} memories will be deleted:` })}`}
                </p>
                <ul className="space-y-2">
                  {preview.items.map((item) => (
                    <li key={item.id} className="rounded-md border px-3 py-2 text-sm">
                      <div className="mb-1 flex flex-wrap items-center gap-1.5">
                        <Badge size="sm" variant="secondary">
                          {item.kind === "rule"
                            ? gt({ context: "memory item kind" })`Rule`
                            : gt({ context: "memory item kind" })`Fact`}
                        </Badge>
                        {item.status === "pending" ? (
                          <Badge size="sm" variant="info">
                            {gt({ context: "memory item status" })`Proposed`}
                          </Badge>
                        ) : item.status === "retired" ? (
                          <Badge size="sm" variant="warning">
                            {gt({ context: "memory item status" })`Retired`}
                          </Badge>
                        ) : null}
                      </div>
                      <p className="whitespace-pre-wrap break-words">{item.content}</p>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </div>
        </DialogPanel>
        <DialogFooter>
          <Button variant="ghost" onClick={() => props.onClose(false)}>
            <T>Cancel</T>
          </Button>
          {action === null || action.kind === "none" ? null : (
            <Button variant="destructive" disabled={busy || !canForget} onClick={() => void run()}>
              {action.kind === "delete" ? (
                <T>Delete and stop learning</T>
              ) : (
                <T>Stop learning from this thread</T>
              )}
            </Button>
          )}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

/** The top of the thread's memory panel: what it taught, its block, and the forget action. */
export function ThreadLearningBar(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}) {
  const gt = useGT();
  const { environmentId, threadId } = props;
  const query = useEnvironmentQuery(threadForgetPreview({ environmentId, input: { threadId } }));
  const canForget = useAtomValue(forgetThreadMemory.permissionAtom(environmentId));
  const canUnblock = useAtomValue(unblockThreadLearning.permissionAtom(environmentId));
  const unblock = useAtomCommand(unblockThreadLearning);
  const requested = useForgetRequested(scopeThreadRef(environmentId, threadId));
  const [open, setOpen] = useState(false);
  const preview = query.data;

  const allowAgain = async () => {
    await unblock({ environmentId, input: { threadId } });
    query.refresh();
  };

  return (
    <div className="space-y-2 border-b px-3 py-2">
      {preview?.block == null ? null : (
        <div className="flex flex-wrap items-center gap-2">
          <Badge size="sm" variant="warning">
            <T>Learning blocked</T>
          </Badge>
          <span className="min-w-0 flex-1 text-muted-foreground text-xs">
            {blockedByParent(preview, threadId) ? (
              <T>
                A thread this one was forked from was forgotten, so it saves nothing new. Allow it
                again in Settings &gt; Memory.
              </T>
            ) : (
              <T>Memories from this thread were forgotten, so it saves nothing new.</T>
            )}
          </span>
          {blockedByParent(preview, threadId) ? null : (
            <Button
              size="xs"
              variant="outline"
              disabled={!canUnblock}
              onClick={() => void allowAgain()}
            >
              <T>Allow learning again</T>
            </Button>
          )}
        </div>
      )}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-muted-foreground text-xs">
          {preview === null
            ? null
            : gt`${plural({ count: preview.items.length }, { one: part`${{ count: preview.items.length }} saved memory came from this thread`, other: part`${{ count: preview.items.length }} saved memories came from this thread` })}`}
        </span>
        <Button
          size="xs"
          variant="ghost-destructive"
          disabled={!canForget}
          onClick={() => {
            query.refresh();
            setOpen(true);
          }}
        >
          <T>Forget memories…</T>
        </Button>
      </div>
      {open || requested ? (
        <ForgetThreadMemoryDialog
          environmentId={environmentId}
          threadId={threadId}
          onClose={() => {
            setOpen(false);
            clearForgetRequest();
            query.refresh();
          }}
        />
      ) : null}
    </div>
  );
}

/** Settings > Memory: threads whose memories were forgotten, each with its undo. */
export function LearningBlocksSection(props: {
  readonly environmentId: EnvironmentId;
  readonly blocks: ReadonlyArray<ThreadLearningBlock>;
  readonly error: string | null;
  readonly onChanged: () => void;
}) {
  const gt = useGT();
  return (
    <SettingsSection id="memory-forgotten-threads" title={gt`Forgotten threads`}>
      <SettingsRow
        title={gt`Threads that learn nothing`}
        description={gt`Threads whose memories you forgot. They and their forks save nothing new until you allow them again. Forget a thread from its menu, or from a saved item's thread below.`}
      />
      {props.error !== null ? (
        <p className="border-t px-3 py-3 text-destructive text-sm sm:px-4">{props.error}</p>
      ) : props.blocks.length === 0 ? (
        <p className="border-t px-3 py-3 text-muted-foreground text-sm sm:px-4">
          <T>No thread is blocked.</T>
        </p>
      ) : (
        <ul>
          {props.blocks.map((block) => (
            <LearningBlockRow
              key={block.threadId}
              environmentId={props.environmentId}
              block={block}
              onChanged={props.onChanged}
            />
          ))}
        </ul>
      )}
    </SettingsSection>
  );
}

function LearningBlockRow(props: {
  readonly environmentId: EnvironmentId;
  readonly block: ThreadLearningBlock;
  readonly onChanged: () => void;
}) {
  const gt = useGT();
  const { environmentId, block } = props;
  const title = useThreadTitle(environmentId, block.threadId);
  const canUnblock = useAtomValue(unblockThreadLearning.permissionAtom(environmentId));
  const unblock = useAtomCommand(unblockThreadLearning);
  return (
    <li className="flex flex-wrap items-center gap-3 border-t px-3 py-3 sm:px-4">
      <div className="min-w-0 flex-1 space-y-1">
        <p className="truncate text-sm">{title ?? gt`A thread this app no longer shows`}</p>
        <p className="flex flex-wrap items-center gap-1.5 text-muted-foreground text-xs">
          <span>
            {gt`${plural({ count: block.forgottenCount }, { one: part`${{ count: block.forgottenCount }} memory deleted`, other: part`${{ count: block.forgottenCount }} memories deleted` })}`}
          </span>
          <span aria-hidden="true">·</span>
          <RelativeTime timestamp={block.blockedAt} />
        </p>
      </div>
      <Button
        size="xs"
        variant="outline"
        disabled={!canUnblock}
        onClick={() =>
          void unblock({ environmentId, input: { threadId: block.threadId } }).then(props.onChanged)
        }
      >
        <T>Allow learning again</T>
      </Button>
    </li>
  );
}

/** A saved item's link to forgetting everything its thread taught. */
export function ForgetItemThreadButton(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly onClick: () => void;
}) {
  const gt = useGT();
  const title = useThreadTitle(props.environmentId, props.threadId);
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            className="max-w-48 truncate underline-offset-2 hover:underline"
            onClick={props.onClick}
          />
        }
      >
        {title === null ? gt`From a thread` : gt`From ${{ title }}`}
      </TooltipTrigger>
      <TooltipPopup side="top">{gt`Forget memories from this thread`}</TooltipPopup>
    </Tooltip>
  );
}
