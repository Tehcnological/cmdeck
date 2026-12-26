import type { LegendListRef } from "@legendapp/list/react";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { MessageId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { msg, useMessages } from "gt-react";
import { type RefObject, useEffect, useRef, useSyncExternalStore } from "react";

import { toastManager } from "../../components/ui/toast";
import { useRightPanelStore } from "../../rightPanelStore";
import { type JumpHistory, nextJumpStep } from "./pins.logic";

interface JumpRequest {
  readonly threadKey: string;
  readonly messageId: MessageId;
}

let pending: JumpRequest | null = null;
const listeners = new Set<() => void>();
const publish = (next: JumpRequest | null) => {
  pending = next;
  for (const listener of listeners) listener();
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** Asks the timeline showing `threadRef` to bring `messageId` into view. */
function requestMessageJump(threadRef: ScopedThreadRef, messageId: MessageId) {
  publish({ threadKey: scopedThreadKey(threadRef), messageId });
}

/**
 * Opens a pin from the Pinned tab. The panel steps aside first: maximized, it leaves the chat
 * column zero-width and inert, and as a sheet on narrow screens it covers the chat.
 */
export function jumpToPinnedMessage(
  threadRef: ScopedThreadRef,
  messageId: MessageId,
  panelIsSheet: boolean,
) {
  const panel = useRightPanelStore.getState();
  panel.setMaximized(threadRef, false);
  if (panelIsSheet) panel.close(threadRef);
  requestMessageJump(threadRef, messageId);
}

const JUMP_VIEW_OFFSET = 24;

/** The timeline's side of a jump: scrolls to the message, loading older history when needed. */
export function useMessagePinJump(input: {
  readonly threadKey: string;
  readonly rows: Parameters<typeof nextJumpStep>[0]["rows"];
  readonly entries: Parameters<typeof nextJumpStep>[0]["entries"];
  readonly history:
    | (JumpHistory & { onLoadEarlier: (throughEntryId?: string) => void })
    | undefined;
  readonly listRef: RefObject<LegendListRef | null>;
  readonly navigate: () => void;
}) {
  const m = useMessages();
  const request = useSyncExternalStore(subscribe, () => pending);
  const paging = useRef<{
    readonly request: JumpRequest;
    readonly requestedCursors: Set<string>;
    loadSeen: boolean;
  } | null>(null);
  const { threadKey, rows, entries, history, listRef, navigate } = input;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- drives the virtual list's scroll and history paging for a jump the Pinned tab asked for
  useEffect(() => {
    if (request === null || request.threadKey !== threadKey) return;
    if (paging.current?.request !== request) {
      paging.current = { request, requestedCursors: new Set(), loadSeen: false };
    }
    const state = paging.current;
    if (history?.loading) state.loadSeen = true;
    const step = nextJumpStep({
      messageId: request.messageId,
      rows,
      entries,
      history,
      paging: state,
    });
    switch (step.kind) {
      case "wait":
        return;
      case "load-earlier":
        state.requestedCursors.add(step.cursor);
        state.loadSeen = false;
        history?.onLoadEarlier(request.messageId);
        return;
      case "scroll":
        publish(null);
        navigate();
        void listRef.current?.scrollToIndex({
          index: step.rowIndex,
          animated: !window.matchMedia("(prefers-reduced-motion: reduce)").matches,
          viewOffset: JUMP_VIEW_OFFSET,
        });
        return;
      case "missing":
        publish(null);
        toastManager.add({
          type: "warning",
          title: m(msg("That message is no longer in this thread")),
          description: m(msg("Unpin it from the pinned messages list.")),
        });
        return;
      case "load-error":
        publish(null);
        toastManager.add({
          type: "error",
          title: m(msg("Could not load earlier messages to reach the pin")),
          description: step.error,
        });
        return;
      case "too-far":
        publish(null);
        toastManager.add({
          type: "info",
          title: m(msg("That pinned message is far back in the thread")),
          description: m(msg("Scroll up to load more of the thread, then try the pin again.")),
        });
        return;
    }
  }, [request, threadKey, rows, entries, history, listRef, navigate, m]);
}
