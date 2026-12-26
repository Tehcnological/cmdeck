import { AttachmentUploadChunkInput, AttachmentUploadChunkResult } from "@t3tools/contracts/assets";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as McpSchema from "effect/ai/McpSchema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";

import * as AssetSigner from "../../assets/AssetSigner.ts";
import { uploadAttachmentChunk } from "../../assets/AssetTransfer.ts";
import * as ServerConfig from "../../config.ts";
import * as ServerSettings from "../../serverSettings.ts";
import type { toolkitRegistration } from "../../mcp/McpHttpServer.ts";
import * as McpInvocationContext from "../../mcp/McpInvocationContext.ts";
import * as McpToolAccess from "../../mcp/McpToolAccess.ts";
import * as ThreadManagementService from "../../orchestration-v2/ThreadManagementService.ts";
import * as DocumentText from "../../provider/DocumentText.ts";

/**
 * Fills an upload from `t3_attachment_prepare_upload` over the link's own `/mcp`, for a host whose
 * `e2eeMode: "require"` refuses the plain upload route to remote callers. Only linked environments
 * see it: a thread move sends its git bundle this way.
 */
const AttachmentUploadChunkTool = Tool.make("t3_attachment_upload_chunk", {
  description:
    "Append one base64 chunk to an upload from `t3_attachment_prepare_upload`. Chunks go in order; offset 0 restarts.",
  parameters: AttachmentUploadChunkInput,
  success: AttachmentUploadChunkResult,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    ServerConfig.ServerConfig,
    FileSystem.FileSystem,
    Path.Path,
    SecureRandom.SecureRandom,
    DocumentText.DocumentText,
  ],
})
  .annotate(Tool.Destructive, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.linkedCallersOnly);

export const toolkit = Toolkit.make(AttachmentUploadChunkTool);

const layer = McpToolAccess.toLayer(
  toolkit,
  Effect.gen(function* () {
    const assetSigner = yield* AssetSigner.AssetSigner;
    const serverSettings = yield* ServerSettings.ServerSettingsService;
    return {
      // The signed upload URL is the grant, as on the HTTP route.
      t3_attachment_upload_chunk: McpToolAccess.writes(
        (input) =>
          Effect.gen(function* () {
            const client = (yield* McpInvocationContext.McpInvocationContext).client;
            if (client?.linked !== true) {
              return yield* new OrchestratorMcpFailure({
                code: "capability_denied",
                message: "Only a linked environment can upload in chunks here.",
              });
            }
            // Require mode keeps files off TLS-terminating hops (tunnels, proxies); Tailscale is end to end.
            const { e2eeMode } = yield* serverSettings.getSettings.pipe(Effect.orDie);
            if (e2eeMode === "require" && client.privateTransport !== true) {
              return yield* new OrchestratorMcpFailure({
                code: "capability_denied",
                message:
                  "This host requires end-to-end encryption, so it takes files from a linked environment only over Tailscale.",
              });
            }
            return yield* uploadAttachmentChunk(input).pipe(
              Effect.provideService(AssetSigner.AssetSigner, assetSigner),
              Effect.mapError(
                (error) =>
                  new OrchestratorMcpFailure({
                    code: error.status >= 500 ? "orchestration_error" : "invalid_request",
                    message: error.detail,
                  }),
              ),
            );
          }),
        { linkedCallers: "allowed" },
      ),
    } satisfies McpToolAccess.Handlers<typeof toolkit.tools>;
  }),
);

export const register = (registration: typeof toolkitRegistration) => registration(toolkit, layer);
