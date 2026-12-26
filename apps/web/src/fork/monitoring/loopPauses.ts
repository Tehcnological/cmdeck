import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "@t3tools/client-runtime/state/runtime";
import { CMDECK_WS_METHODS } from "@t3tools/contracts/fork";

import { connectionAtomRuntime } from "../../connection/runtime";

/** Ticks when the server pauses a run or any client resumes or dismisses one. */
const loopPauseChanges = createEnvironmentRpcSubscriptionAtomFamily(connectionAtomRuntime, {
  label: "environment-data:cmdeck:loop-pause-changes",
  tag: CMDECK_WS_METHODS.loopPausesChanges,
});

/** Threads paused for looping (WI-4.08): one list per environment, read again on each change. */
export const loopPauseList = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:cmdeck:loop-pauses",
  tag: CMDECK_WS_METHODS.loopPausesList,
  staleTimeMs: 30_000,
  refreshTrigger: ({ environmentId }) => loopPauseChanges({ environmentId, input: {} }),
});

export const clearLoopPause = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:cmdeck:loop-pause-clear",
  tag: CMDECK_WS_METHODS.loopPausesClear,
});

/** The alert the server raises when it pauses a run, by its id. */
export const isLoopPauseAlert = (alertId: string) => alertId.startsWith("loop-pause:");
