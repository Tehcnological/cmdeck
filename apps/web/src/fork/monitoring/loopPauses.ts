import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
} from "@t3tools/client-runtime/state/runtime";
import { CMDECK_WS_METHODS } from "@t3tools/contracts";

import { connectionAtomRuntime } from "../../connection/runtime";

/** Threads paused for looping (WI-4.08): one list per environment, refreshed on each pause alert. */
export const loopPauseList = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:cmdeck:loop-pauses",
  tag: CMDECK_WS_METHODS.loopPausesList,
  staleTimeMs: 30_000,
});

export const clearLoopPause = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:cmdeck:loop-pause-clear",
  tag: CMDECK_WS_METHODS.loopPausesClear,
});

/** The alert the server raises when it pauses a run, by its id. */
export const isLoopPauseAlert = (alertId: string) => alertId.startsWith("loop-pause:");
