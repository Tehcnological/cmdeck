import {
  type ServerElementPickInput,
  ServerElementPickResultSchema,
} from "@t3tools/contracts/fork";
import type { PreviewAnnotationPayload } from "@t3tools/contracts/ipc";
import * as Schema from "effect/Schema";

interface Size {
  readonly width: number;
  readonly height: number;
}

/**
 * Maps a pointer on the stream canvas to page CSS px. The canvas draws frames `object-contain`,
 * so the frame is letterboxed inside the element box; frames are device px at the viewer's own
 * pixel ratio, which the frame-to-viewport ratio cancels out. Scroll needs no term: the page
 * resolves points against its own viewport. Null outside the drawn frame.
 */
export function streamPointToPage(
  pointer: { readonly x: number; readonly y: number },
  box: { readonly left: number; readonly top: number } & Size,
  frame: Size,
  viewport: Size,
): { readonly x: number; readonly y: number } | null {
  const fit = Math.min(box.width / frame.width, box.height / frame.height);
  const width = frame.width * fit;
  const height = frame.height * fit;
  if (!(width > 0 && height > 0 && viewport.width > 0 && viewport.height > 0)) return null;
  const x = ((pointer.x - box.left - (box.width - width) / 2) * viewport.width) / width;
  const y = ((pointer.y - box.top - (box.height - height) / 2) * viewport.height) / height;
  if (x < 0 || y < 0 || x > viewport.width || y > viewport.height) return null;
  return { x, y };
}

export interface ServerElementPickBinding {
  /** Armed: the next primary press on the stream picks instead of clicking the page. */
  readonly active: boolean;
  /** A pick is waiting for the server; pointer input stays away from the page meanwhile. */
  readonly pending: boolean;
  /** Starts a pick and returns the id its reply must carry. */
  readonly onPicking: () => string;
  readonly onResult: (message: unknown) => void;
}

export interface ServerPickState {
  readonly armedTab: string | null;
  readonly pending: { readonly tabKey: string; readonly requestId: string } | null;
}

export const IDLE_SERVER_PICK: ServerPickState = { armedTab: null, pending: null };

/** The pick button and Esc: end an armed or pending pick, otherwise arm `tabKey`. */
export function toggleServerPick(state: ServerPickState, tabKey: string): ServerPickState {
  return state.armedTab !== null || state.pending !== null
    ? IDLE_SERVER_PICK
    : { armedTab: tabKey, pending: null };
}

/** Only the reply to the pick still pending counts; one for a cancelled or timed-out pick is stale. */
export function answersPendingPick(state: ServerPickState, message: unknown): boolean {
  if (state.pending === null || typeof message !== "object" || message === null) return false;
  // A server from before request ids sends no `requestId` at all; take its reply as before.
  if (!("requestId" in message)) return true;
  return Reflect.get(message, "requestId") === state.pending.requestId;
}

/** Returns true when the event belonged to the picker and must not reach the page. */
export function interceptElementPick(
  event: {
    readonly type: string;
    readonly isPrimary: boolean;
    readonly button: number;
    readonly clientX: number;
    readonly clientY: number;
    preventDefault(): void;
  },
  binding: ServerElementPickBinding | undefined,
  canvas: (Size & { getBoundingClientRect(): { left: number; top: number } & Size }) | null,
  viewport: Size | null,
  send: (input: ServerElementPickInput) => void,
): boolean {
  if (!binding || (!binding.active && !binding.pending)) return false;
  event.preventDefault();
  if (binding.pending || event.type !== "pointerdown" || !event.isPrimary || event.button !== 0)
    return true;
  const point =
    canvas && viewport
      ? streamPointToPage(
          { x: event.clientX, y: event.clientY },
          canvas.getBoundingClientRect(),
          canvas,
          viewport,
        )
      : null;
  if (!point) return true;
  send({ type: "pickElement", x: point.x, y: point.y, requestId: binding.onPicking() });
  return true;
}

const decodePick = Schema.decodeUnknownOption(ServerElementPickResultSchema);

/**
 * Builds the same annotation the desktop picker hands the composer, so prompts and chips read
 * one `element` context format whichever surface picked it.
 */
export function annotationFromServerPick(
  message: unknown,
  id: string,
): PreviewAnnotationPayload | null {
  const decoded = decodePick(message);
  if (decoded._tag === "None") return null;
  const { element, rect, screenshot } = decoded.value;
  if (!element || !rect) return null;
  return {
    id,
    pageUrl: element.pageUrl,
    pageTitle: element.pageTitle,
    comment: "",
    elements: [{ id, element, rect }],
    regions: [],
    strokes: [],
    styleChanges: [],
    screenshot,
    createdAt: element.pickedAt,
  };
}
