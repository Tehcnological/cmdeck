import { CMDECK_WS_METHODS } from "@t3tools/contracts";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
} from "@t3tools/client-runtime/state/runtime";

import { connectionAtomRuntime } from "../connection/runtime";

/** The room and its log; the panel reads it again whenever a member starts or ends a turn. */
export const agentRoomQuery = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:cmdeck:agent-room",
  tag: CMDECK_WS_METHODS.agentRoomRead,
});

export const createAgentRoom = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:cmdeck:agent-room-create",
  tag: CMDECK_WS_METHODS.agentRoomCreate,
});

export const bindAgentRoomSpecialist = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:cmdeck:agent-room-bind",
  tag: CMDECK_WS_METHODS.agentRoomBind,
});

export const unbindAgentRoomSpecialist = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:cmdeck:agent-room-unbind",
  tag: CMDECK_WS_METHODS.agentRoomUnbind,
});

export const closeAgentRoom = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:cmdeck:agent-room-close",
  tag: CMDECK_WS_METHODS.agentRoomClose,
});

export const postToAgentRoom = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:cmdeck:agent-room-post",
  tag: CMDECK_WS_METHODS.agentRoomPost,
});
