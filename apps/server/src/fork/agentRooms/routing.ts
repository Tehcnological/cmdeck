// Routing rules ported from kirodotdev/KiroCrew@b75544f0dbef43b7340800819b36ae6cf9fbc2bd
// src/kiro_crew/channel.py `Channel._append` (Apache-2.0). Changes: mentions are parsed from the
// text instead of sent beside it; a member's reply goes back to whoever asked (Kiro's thread-reply
// rule) since a T3 turn is the reply; the hop limit of the agent brakes replaces the A2A count.
import { AGENT_ROOM_ORCHESTRATOR_NAME, type AgentRoomSpecialist } from "@t3tools/contracts/fork";

/** Who wrote a room message: the user, or a member by its room name. */
export type RoomAuthor = "user" | string;

/** `@name` at the start or after whitespace or an opening bracket, so emails never match. */
const MENTION_NAME = /(?<=^|[\s([{"'])@([a-z][a-z0-9_-]{0,31})(?![a-z0-9_-])/giu;

/**
 * Distinct lowercase names written as `@name`, in order of first use. The word joiner the mention
 * breaker adds to forwarded text is ignored, so an agent quoting a name back still addresses it.
 */
export const parseMentions = (text: string): ReadonlyArray<string> => [
  ...new Set(
    Array.from(text.replace(/⁠/gu, "").matchAll(MENTION_NAME), (match) => match[1]!.toLowerCase()),
  ),
];

/** The names a message opens with ("@coder, @reviewer and ..."), before its first other word. */
const LEADING_MENTIONS = /^\s*(?:@[a-z][a-z0-9_-]{0,31}(?![a-z0-9_-])[\s,&]*(?:and\s+)?)+/iu;

/**
 * The user addresses members by opening with their names; "Ask @coder to ..." is a request to the
 * orchestrator, not a message for the coder.
 */
const leadingMentions = (text: string): ReadonlyArray<string> =>
  parseMentions(text.match(LEADING_MENTIONS)?.[0] ?? "");

export interface RouteInput {
  readonly specialists: ReadonlyArray<AgentRoomSpecialist>;
  readonly from: RoomAuthor;
  readonly text: string;
  /** For a member's reply to requests: who asked (several when they steered into one run). */
  readonly inReplyTo?: ReadonlyArray<RoomAuthor>;
}

export interface Route {
  /** Members the message goes to, by room name. */
  readonly to: ReadonlyArray<string>;
  /** It goes back to whoever asked, so the answer to it is the end of that exchange. */
  readonly returned: boolean;
}

/**
 * Named members get a message (the user names them at the start); the user's unnamed one goes to
 * the orchestrator; an unnamed reply to a request goes back to a member that asked. An unnamed answer to a returned reply goes nowhere,
 * so two members never bounce replies until the hop limit. Non-member names are plain text.
 */
export const route = (input: RouteInput): Route => {
  const members = new Set([
    AGENT_ROOM_ORCHESTRATOR_NAME,
    ...input.specialists.map((specialist) => specialist.name),
  ]);
  const mentioned = input.from === "user" ? leadingMentions(input.text) : parseMentions(input.text);
  const named = mentioned.filter((name) => members.has(name) && name !== input.from);
  if (named.length > 0) return { to: named, returned: false };
  if (input.from === "user") return { to: [AGENT_ROOM_ORCHESTRATOR_NAME], returned: false };
  const askers = [...new Set(input.inReplyTo ?? [])].filter(
    (asker) => asker !== "user" && asker !== input.from && members.has(asker),
  );
  return askers.length > 0 ? { to: askers, returned: true } : { to: [], returned: false };
};
