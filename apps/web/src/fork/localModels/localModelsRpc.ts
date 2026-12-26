import { createEnvironmentRpcCommand } from "@t3tools/client-runtime/state/runtime";
import { CMDECK_WS_METHODS } from "@t3tools/contracts/fork";

import { connectionAtomRuntime } from "../../connection/runtime";

export const setLocalModels = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:cmdeck:local-models-set",
  tag: CMDECK_WS_METHODS.localModelsSet,
});
