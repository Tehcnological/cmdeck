import { threadKey } from "@t3tools/client-runtime/state/entities";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";

import { appAtomRegistry } from "../../rpc/atomRegistry";
import { serverEnvironment } from "../../state/server";
import { openForkPanel } from "../panels";
import { useForgetRequest } from "./forgetThreadRequest";
import { threadForgetPreview } from "./memoryRpc";

/** The thread menu offers "Forget memories" only while memory is on for the thread's server. */
export function canForgetThreadMemory(environmentId: EnvironmentId): boolean {
  return (
    appAtomRegistry.get(serverEnvironment.settingsValueAtom(environmentId))?.cmdeck
      .memoryEnabled === true
  );
}

/** Opens the thread's memory panel with the forget dialog, on a freshly read preview. */
export function requestForgetThreadMemory(threadRef: ScopedThreadRef) {
  appAtomRegistry.refresh(
    threadForgetPreview({
      environmentId: threadRef.environmentId,
      input: { threadId: threadRef.threadId },
    }),
  );
  useForgetRequest.setState({ key: threadKey(threadRef) });
  openForkPanel(threadRef, "memory");
}
