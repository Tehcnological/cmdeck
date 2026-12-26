import { createEnvironmentRpcCommand } from "@t3tools/client-runtime/state/runtime";
import { CMDECK_WS_METHODS } from "@t3tools/contracts/fork";

import { connectionAtomRuntime } from "../../connection/runtime";

export const setDecisionConsent = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:cmdeck:decisions-set-consent",
  tag: CMDECK_WS_METHODS.decisionsSetConsent,
});
