import * as Schema from "effect/Schema";

import {
  PickedElementPayloadSchema,
  PreviewAnnotationRectSchema,
  PreviewAnnotationScreenshotSchema,
} from "../ipc.ts";

/** Matches the desktop picker's fallback HTML preview length. */
export const SERVER_ELEMENT_PICK_HTML_MAX_CHARS = 500;

export const SERVER_ELEMENT_PICK_REQUEST_ID_MAX_CHARS = 64;

/** A viewer's pick at page CSS px on a streamed server tab. */
export interface ServerElementPickInput {
  readonly type: "pickElement";
  readonly x: number;
  readonly y: number;
  readonly requestId: string;
}

/**
 * A streamed server tab's answer to a viewer's `pickElement` input, sent once on the viewer
 * socket as `{ type: "elementPicked", ... }`. `element` is null when nothing was under the point.
 * `requestId` echoes the input's, so a viewer drops replies to picks it already gave up on.
 */
export const ServerElementPickResultSchema = Schema.Struct({
  requestId: Schema.NullOr(
    Schema.String.check(Schema.isMaxLength(SERVER_ELEMENT_PICK_REQUEST_ID_MAX_CHARS)),
  ),
  element: Schema.NullOr(PickedElementPayloadSchema),
  rect: Schema.NullOr(PreviewAnnotationRectSchema),
  screenshot: Schema.NullOr(PreviewAnnotationScreenshotSchema),
});
export type ServerElementPickResult = typeof ServerElementPickResultSchema.Type;
