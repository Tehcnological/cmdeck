import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useGT } from "gt-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { readComposerImageBytes } from "~/components/chat/composerAttachmentFiles";
import { stackedThreadToast, toastManager } from "~/components/ui/toast";
import { useComposerDraftStore } from "~/composerDraftStore";
import { dataUrlToFile } from "~/lib/imageCompression";
import { randomUUID } from "~/lib/utils";
import {
  annotationFromServerPick,
  answersPendingPick,
  IDLE_SERVER_PICK,
  type ServerElementPickBinding,
  type ServerPickState,
  toggleServerPick,
} from "./elementPick.logic";

// The server bounds each page step to 5 s; past this the reply was dropped with a stalled stream.
const PICK_REPLY_TIMEOUT_MS = 15_000;

/**
 * Element picking for a server tab streamed to this client. `tabKey` is the runtime tab id of a
 * streamed server tab, or null where the desktop picker (or nothing) applies.
 */
export function useServerElementPick(input: {
  readonly threadRef: ScopedThreadRef;
  readonly tabKey: string | null;
  readonly controlled: boolean;
}) {
  const { threadRef, tabKey, controlled } = input;
  const gt = useGT();
  const addPreviewAnnotation = useComposerDraftStore((store) => store.addPreviewAnnotation);
  const addImage = useComposerDraftStore((store) => store.addImage);
  const [pick, setPick] = useState<ServerPickState>(IDLE_SERVER_PICK);
  // Replies and timers read the latest pick before React re-renders.
  const pickRef = useRef(pick);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isServerTab = tabKey !== null;
  const active = isServerTab && controlled && pick.armedTab === tabKey;
  const pending = isServerTab && pick.pending?.tabKey === tabKey;

  const update = (next: ServerPickState) => {
    if (timerRef.current !== null) clearTimeout(timerRef.current);
    timerRef.current = null;
    pickRef.current = next;
    setPick(next);
  };
  const cancel = useEffectEvent(() => update(IDLE_SERVER_PICK));

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Esc cancels an armed or pending pick, as the pick button's tooltip promises
  useEffect(() => {
    if (!active && !pending) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      cancel();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [active, pending]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a pick belongs to its tab: switching tabs or closing the preview drops it and its reply timer
  useEffect(() => {
    if (tabKey === null) return;
    return () => cancel();
  }, [tabKey]);

  const onResult = async (message: unknown) => {
    if (!answersPendingPick(pickRef.current, message)) return;
    update(IDLE_SERVER_PICK);
    const annotation = annotationFromServerPick(message, randomUUID());
    if (!annotation) {
      toastManager.add(
        stackedThreadToast({ type: "info", title: gt`No element to pick at that spot` }),
      );
      return;
    }
    const screenshot = annotation.screenshot;
    const mimeType = screenshot?.dataUrl.startsWith("data:image/jpeg;")
      ? "image/jpeg"
      : "image/png";
    const file = screenshot
      ? dataUrlToFile(
          screenshot.dataUrl,
          `preview-annotation-${annotation.id}.${mimeType === "image/jpeg" ? "jpg" : "png"}`,
          mimeType,
        )
      : null;
    if (file) await readComposerImageBytes(file);
    addPreviewAnnotation(threadRef, annotation);
    if (file && screenshot) {
      addImage(threadRef, {
        type: "image",
        id: annotation.id,
        name: file.name,
        mimeType,
        sizeBytes: file.size,
        previewUrl: screenshot.dataUrl,
        file,
      });
    } else {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Could not capture the picked element`,
          description: gt`The annotation was kept without the screenshot.`,
        }),
      );
    }
  };

  const surface: ServerElementPickBinding | undefined =
    tabKey === null
      ? undefined
      : {
          active,
          pending,
          onPicking: () => {
            const requestId = randomUUID();
            update({ armedTab: null, pending: { tabKey, requestId } });
            timerRef.current = setTimeout(() => {
              if (pickRef.current.pending?.requestId !== requestId) return;
              update(IDLE_SERVER_PICK);
              toastManager.add(
                stackedThreadToast({
                  type: "error",
                  title: gt`The page did not answer the pick`,
                }),
              );
            }, PICK_REPLY_TIMEOUT_MS);
            return requestId;
          },
          onResult: (message) => void onResult(message),
        };

  return {
    active: active || pending,
    disabled: isServerTab && !controlled,
    disabledReason:
      isServerTab && !controlled ? gt`Take control of this tab to pick an element` : undefined,
    onPick: tabKey === null ? undefined : () => update(toggleServerPick(pickRef.current, tabKey)),
    surface,
  };
}
