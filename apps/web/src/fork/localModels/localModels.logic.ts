import type { ServerProvider } from "@t3tools/contracts";
import { msg } from "gt-react";

import { m, type MessageResolver } from "../../i18n/messages";

/** A thread on a local chat model cannot send while local models are off. */
export const blocksLocalSend = (
  off: boolean,
  provider: Pick<ServerProvider, "inference"> | null | undefined,
): boolean => off && provider?.inference === "local";

/** The composer's send-disabled reason for that case, or null. */
export function localModelsSendBlockReason(
  settings: { readonly cmdeck: { readonly localModelsOff: boolean } },
  provider: Pick<ServerProvider, "inference"> | null | undefined,
  resolve: MessageResolver = m,
): string | null {
  return blocksLocalSend(settings.cmdeck.localModelsOff, provider)
    ? resolve(msg("Local models are off. Turn them on to send."))
    : null;
}
