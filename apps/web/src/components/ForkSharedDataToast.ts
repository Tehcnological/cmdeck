import type { ServerConfig } from "@t3tools/contracts/server";
import { getMessages, msg } from "gt-react";

import { appAtomRegistry } from "../rpc/atomRegistry";
import { primaryServerConfigAtom } from "../state/server";
import { stackedThreadToast, toastManager } from "./ui/toast";

/** Fork-only: the server reports data-folder problems (a database from a newer CMDeck, a runtime
 * CMDeck did not install). The description is server-authored English; it stays up until
 * dismissed, once per page load. */
export function startForkSharedDataToasts(): () => void {
  const shown = new Set<string>();
  const show = async (config: ServerConfig | null) => {
    for (const issue of config?.issues ?? []) {
      if (issue.kind !== "fork.shared-data" || shown.has(issue.message)) continue;
      shown.add(issue.message);
      toastManager.add(
        stackedThreadToast({
          type: "warning",
          title: (await getMessages())(msg("Check this data folder")),
          description: issue.message,
          timeout: 0,
        }),
      );
    }
  };
  return appAtomRegistry.subscribe(primaryServerConfigAtom, (config) => void show(config), {
    immediate: true,
  });
}
