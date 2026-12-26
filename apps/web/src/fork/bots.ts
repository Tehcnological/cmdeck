import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "@t3tools/client-runtime/state/runtime";
import { CMDECK_WS_METHODS } from "@t3tools/contracts/fork";

import { connectionAtomRuntime } from "../connection/runtime";

/** Ticks when any client or agent changes a bot. */
const botChanges = createEnvironmentRpcSubscriptionAtomFamily(connectionAtomRuntime, {
  label: "environment-data:cmdeck:bot-changes",
  tag: CMDECK_WS_METHODS.botsChanges,
});

/** One list per environment, shared by the settings section and every sidebar badge. */
export const botList = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:cmdeck:bots",
  tag: CMDECK_WS_METHODS.botsList,
  staleTimeMs: 60_000,
  refreshTrigger: ({ environmentId }) => botChanges({ environmentId, input: {} }),
});

export const createBot = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:cmdeck:bot-create",
  tag: CMDECK_WS_METHODS.botsCreate,
});

export const updateBot = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:cmdeck:bot-update",
  tag: CMDECK_WS_METHODS.botsUpdate,
});

export const deleteBot = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:cmdeck:bot-delete",
  tag: CMDECK_WS_METHODS.botsDelete,
});

export const restoreBot = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:cmdeck:bot-restore",
  tag: CMDECK_WS_METHODS.botsRestore,
});

export const scheduleBot = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:cmdeck:bot-schedule",
  tag: CMDECK_WS_METHODS.botsSchedule,
});

export const wakeBot = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:cmdeck:bot-wake",
  tag: CMDECK_WS_METHODS.botsWake,
});
