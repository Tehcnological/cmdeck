import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
} from "@t3tools/client-runtime/state/runtime";
import { CMDECK_WS_METHODS } from "@t3tools/contracts/fork";
import * as Atom from "effect/reactivity/Atom";

import { connectionAtomRuntime } from "../connection/runtime";

/** A preset reopened from the palette after "Keep mine", so the banner offers it again. */
export const reopenedPresetAtom = Atom.make<string | null>(null).pipe(Atom.keepAlive);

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
