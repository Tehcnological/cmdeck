import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ServerProvider } from "@t3tools/contracts/server";
import { mSource, msg } from "gt-react";

import type { MessageResolver } from "../../i18n/messages";

type Provider = Pick<ServerProvider, "inference"> | null | undefined;

/** Settings from an older server, or a test fixture, may have no `cmdeck` block. */
export const isLocalModelsOff = (settings: {
  readonly cmdeck?: { readonly localModelsOff?: boolean } | undefined;
}): boolean => settings.cmdeck?.localModelsOff === true;

/** A thread on a local chat model cannot send while local models are off. */
export const blocksLocalSend = (off: boolean, provider: Provider): boolean =>
  off && provider?.inference === "local";

/**
 * The composer's send-disabled reason for that case, or null. A multi-model send checks every
 * selected model's provider.
 */
export function localModelsSendBlockReason(
  settings: Parameters<typeof isLocalModelsOff>[0],
  provider: Provider,
  multipleModelSelections: ReadonlyArray<Pick<ModelSelection, "instanceId">> | null,
  providers: ReadonlyArray<Pick<ServerProvider, "inference" | "instanceId">>,
  resolve: MessageResolver = mSource,
): string | null {
  const off = isLocalModelsOff(settings);
  const blocked =
    multipleModelSelections === null
      ? blocksLocalSend(off, provider)
      : multipleModelSelections.some((selection) =>
          blocksLocalSend(
            off,
            providers.find((candidate) => candidate.instanceId === selection.instanceId),
          ),
        );
  return blocked ? resolve(msg("Local models are off. Turn them on to send.")) : null;
}
