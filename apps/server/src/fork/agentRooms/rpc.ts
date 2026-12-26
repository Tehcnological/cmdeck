import {
  AgentRoomError,
  CMDECK_WS_METHODS,
  type ForkRpcModuleHandlers,
} from "@t3tools/contracts/fork";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

import { AgentRooms } from "./AgentRooms.ts";

export const handlers = Effect.gen(function* () {
  const rooms = yield* Effect.serviceOption(AgentRooms);
  const noRooms = Effect.fail(new AgentRoomError({ reason: "Agent rooms are not available." }));
  return {
    [CMDECK_WS_METHODS.agentRoomRead]: (input) =>
      Option.isSome(rooms) ? rooms.value.read(input.threadId) : noRooms,
    [CMDECK_WS_METHODS.agentRoomCreate]: (input) =>
      Option.isSome(rooms) ? rooms.value.create(input.threadId) : noRooms,
    [CMDECK_WS_METHODS.agentRoomBind]: (input) =>
      Option.isSome(rooms)
        ? rooms.value.bind({
            roomThreadId: input.threadId,
            name: input.name,
            specialistThreadId: input.specialistThreadId,
          })
        : noRooms,
    [CMDECK_WS_METHODS.agentRoomUnbind]: (input) =>
      Option.isSome(rooms)
        ? rooms.value.unbind({ roomThreadId: input.threadId, name: input.name })
        : noRooms,
    [CMDECK_WS_METHODS.agentRoomClose]: (input) =>
      Option.isSome(rooms) ? rooms.value.close(input.threadId) : noRooms,
    [CMDECK_WS_METHODS.agentRoomPost]: (input) =>
      Option.isSome(rooms)
        ? rooms.value
            .post({ roomThreadId: input.threadId, text: input.text, from: "user" })
            .pipe(Effect.map((to) => ({ to })))
        : noRooms,
    [CMDECK_WS_METHODS.agentRoomChanges]: (input) =>
      Option.isSome(rooms) ? Stream.unwrap(rooms.value.changes(input.threadId)) : Stream.empty,
  } satisfies ForkRpcModuleHandlers<"agentRooms">;
});
