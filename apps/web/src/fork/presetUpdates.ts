import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
} from "@t3tools/client-runtime/state/runtime";
import { CMDECK_WS_METHODS } from "@t3tools/contracts";

import { connectionAtomRuntime } from "../connection/runtime";

/** Bundled presets against the workflows folder; with `review`, also that preset's diff. */
export const presetStatus = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:cmdeck:workflow-preset-status",
  tag: CMDECK_WS_METHODS.workflowPresetStatus,
  staleTimeMs: 30_000,
});

export const updatePreset = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:cmdeck:workflow-preset-update",
  tag: CMDECK_WS_METHODS.workflowPresetUpdate,
});
