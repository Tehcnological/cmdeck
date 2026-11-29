// Room shape adapted from kirodotdev/KiroCrew@b75544f0dbef43b7340800819b36ae6cf9fbc2bd
// src/kiro_crew/channel.py (Apache-2.0). Changes: members are T3 threads named in the room, the
// orchestrator is the room thread itself, and the log keeps forwarded messages only.
import * as Schema from "effect/Schema";

import { IsoDateTime, ThreadId } from "../baseSchemas.ts";

/** What `@name` addresses: lowercase, starting with a letter, as typed after the `@`. */
export const AGENT_ROOM_NAME_PATTERN = /^[a-z][a-z0-9_-]{0,31}$/u;
/** The room thread's own name in the room; no specialist may take it. */
export const AGENT_ROOM_ORCHESTRATOR_NAME = "orchestrator";
export const AGENT_ROOM_MAX_SPECIALISTS = 8;
/** A post's text, checked on the whole text before anything is forwarded. */
export const AGENT_ROOM_POST_MAX_CHARS = 8_000;
/** What the room log keeps of one message; the member's thread has the whole text. */
export const AGENT_ROOM_LOG_TEXT_MAX_CHARS = 2_000;
/** Messages a room keeps, newest first out, as Kiro's channel ring does. */
export const AGENT_ROOM_LOG_KEPT = 100;

export const AgentRoomMemberName = Schema.String.check(Schema.isPattern(AGENT_ROOM_NAME_PATTERN));
export type AgentRoomMemberName = typeof AgentRoomMemberName.Type;

export const AgentRoomSpecialist = Schema.Struct({
  name: AgentRoomMemberName,
  threadId: ThreadId,
});
export type AgentRoomSpecialist = typeof AgentRoomSpecialist.Type;

/** `from` is `user`, `system` or a member name; `to` lists the members it was forwarded to. */
export const AgentRoomMessage = Schema.Struct({
  id: Schema.String,
  from: Schema.String,
  to: Schema.Array(Schema.String),
  /** An agent's words are data: render as text, never markup. */
  text: Schema.String,
  createdAt: IsoDateTime,
});
export type AgentRoomMessage = typeof AgentRoomMessage.Type;

export const AgentRoomThreadInput = Schema.Struct({ threadId: ThreadId });
export type AgentRoomThreadInput = typeof AgentRoomThreadInput.Type;

export const AgentRoomReadResult = Schema.Struct({
  /** False when the thread holds no room; the log is then empty. */
  room: Schema.Boolean,
  specialists: Schema.Array(AgentRoomSpecialist),
  messages: Schema.Array(AgentRoomMessage),
});
export type AgentRoomReadResult = typeof AgentRoomReadResult.Type;

export const AgentRoomBindInput = Schema.Struct({
  threadId: ThreadId,
  name: AgentRoomMemberName,
  specialistThreadId: ThreadId,
});
export type AgentRoomBindInput = typeof AgentRoomBindInput.Type;

export const AgentRoomUnbindInput = Schema.Struct({
  threadId: ThreadId,
  name: AgentRoomMemberName,
});
export type AgentRoomUnbindInput = typeof AgentRoomUnbindInput.Type;

export const AgentRoomPostInput = Schema.Struct({
  threadId: ThreadId,
  text: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(AGENT_ROOM_POST_MAX_CHARS)),
});
export type AgentRoomPostInput = typeof AgentRoomPostInput.Type;

export const AgentRoomPostResult = Schema.Struct({
  /** Members the post went to; empty when every forward was refused (the log says why). */
  to: Schema.Array(Schema.String),
});
export type AgentRoomPostResult = typeof AgentRoomPostResult.Type;

export class AgentRoomError extends Schema.TaggedError<AgentRoomError>()("AgentRoomError", {
  reason: Schema.String,
}) {
  override get message(): string {
    return this.reason;
  }
}
