import { ASSET_TRANSFER_CHUNK_BYTES } from "@t3tools/contracts/assets";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { E2EE_REQUIRED_CODE } from "@t3tools/shared/socketE2ee";
import * as Effect from "effect/Effect";
import type * as HttpClientResponse from "effect/http/HttpClientResponse";

import type * as McpInvocationContext from "../../mcp/McpInvocationContext.ts";
import type * as PeerForwarding from "../../peer/PeerForwarding.ts";
import { toolkit } from "./mcpTools.ts";

/** The plain upload route's answer when its host requires end-to-end encryption. */
export const refusedForE2ee = (response: HttpClientResponse.HttpClientResponse) =>
  response.status !== 403
    ? Effect.succeed(false)
    : response.json.pipe(
        Effect.map(
          (body) =>
            typeof body === "object" &&
            body !== null &&
            (body as { readonly code?: unknown }).code === E2EE_REQUIRED_CODE,
        ),
        Effect.orElseSucceed(() => false),
      );

/**
 * Sends a prepared upload's bytes over the link's own `/mcp`, the channel its tool calls and
 * the moved conversation already use, instead of the plain upload route such a host refuses.
 */
export const uploadOverLink = Effect.fn("HandoffTransfer.uploadOverLink")(function* (
  forwarding: PeerForwarding.PeerForwarding["Service"],
  scope: McpInvocationContext.McpThreadInvocationScope,
  environmentId: EnvironmentId,
  relativeUrl: string,
  bytes: Uint8Array,
) {
  for (let offset = 0; offset < bytes.byteLength; offset += ASSET_TRANSFER_CHUNK_BYTES) {
    yield* forwarding.call(scope, toolkit.tools.t3_attachment_upload_chunk, environmentId, {
      relativeUrl,
      offset,
      data: bytes.subarray(offset, offset + ASSET_TRANSFER_CHUNK_BYTES),
    });
  }
});
