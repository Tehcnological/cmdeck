import { createEnvironmentRpcQueryAtomFamily } from "@t3tools/client-runtime/state/runtime";
import { CMDECK_WS_METHODS } from "@t3tools/contracts/fork";

import { connectionAtomRuntime } from "../../connection/runtime";

/** Read only while thread details show it; turns never push it. */
export const threadContextBreakdown = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:cmdeck:context-breakdown",
  tag: CMDECK_WS_METHODS.contextBreakdownGet,
});
