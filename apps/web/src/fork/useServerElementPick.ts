import type { ScopedThreadRef } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { useEffect, useRef, useState } from "react";

import { readComposerImageBytes } from "~/components/chat/composerAttachmentFiles";
import { stackedThreadToast, toastManager } from "~/components/ui/toast";
import { useComposerDraftStore } from "~/composerDraftStore";
import { dataUrlToFile } from "~/lib/imageCompression";
import { randomUUID } from "~/lib/utils";
import { annotationFromServerPick, type ServerElementPickBinding } from "./elementPick.logic";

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
  const [armedTab, setArmedTab] = useState<string | null>(null);
  const [pendingTab, setPendingTab] = useState<string | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isServerTab = tabKey !== null;
  const active = isServerTab && controlled && armedTab === tabKey;
  const pending = isServerTab && pendingTab === tabKey;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Esc cancels an armed pick, as the pick button's tooltip promises
  useEffect(() => {
    if (!active) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      setArmedTab(null);
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [active]);

  const settle = () => {
    if (timerRef.current !== null) clearTimeout(timerRef.current);
    timerRef.current = null;
    setPendingTab(null);
  };

  const onResult = async (message: unknown) => {
    if (pendingTab === null) return;
    settle();
    const annotation = annotationFromServerPick(message, randomUUID());
    if (!annotation) {
      toastManager.add(
        stackedThreadToast({ type: "info", title: gt("No element to pick at that spot") }),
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
          title: gt("Could not capture the picked element"),
          description: gt("The annotation was kept without the screenshot."),
        }),
      );
    }
  };

  const binding: ServerElementPickBinding = {
    active,
    pending,
    onPicking: () => {
      setArmedTab(null);
      setPendingTab(tabKey);
      if (timerRef.current !== null) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => {
        timerRef.current = null;
        setPendingTab(null);
        toastManager.add(
          stackedThreadToast({ type: "error", title: gt("The page did not answer the pick") }),
        );
      }, PICK_REPLY_TIMEOUT_MS);
    },
    onResult: (message) => void onResult(message),
  };

  return {
    active: active || pending,
    disabled: isServerTab && !controlled,
    disabledReason:
      isServerTab && !controlled ? gt("Take control of this tab to pick an element") : undefined,
    onPick: isServerTab ? () => setArmedTab(active ? null : tabKey) : undefined,
    surface: isServerTab ? binding : undefined,
  };
}
