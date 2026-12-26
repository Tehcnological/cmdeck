import { AuthAccessWriteScope, AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";

import { useEnvironmentScope } from "../state/session";

/** The settings `changesAccessGatedSetting` names: the server asks for access:write as well. */
export function useCanWriteAccessGatedSettings(environmentId: EnvironmentId): boolean {
  // Not the updateSettings permission atom: that method is unguarded on the client, so always true.
  const canWriteSettings = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const canWriteAccess = useEnvironmentScope(environmentId, AuthAccessWriteScope);
  return canWriteSettings && canWriteAccess;
}
