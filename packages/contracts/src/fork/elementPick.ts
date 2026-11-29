import * as Schema from "effect/Schema";

import {
  PickedElementPayloadSchema,
  PreviewAnnotationRectSchema,
  PreviewAnnotationScreenshotSchema,
} from "../ipc.ts";

/** Matches the desktop picker's fallback HTML preview length. */
export const SERVER_ELEMENT_PICK_HTML_MAX_CHARS = 500;

/**
 * A streamed server tab's answer to a viewer's `pickElement` input, sent once on the viewer
 * socket as `{ type: "elementPicked", ... }`. `element` is null when nothing was under the point.
 */
export const ServerElementPickResultSchema = Schema.Struct({
  element: Schema.NullOr(PickedElementPayloadSchema),
  rect: Schema.NullOr(PreviewAnnotationRectSchema),
  screenshot: Schema.NullOr(PreviewAnnotationScreenshotSchema),
});
export type ServerElementPickResult = typeof ServerElementPickResultSchema.Type;
