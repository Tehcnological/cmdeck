// Cases follow kirodotdev/KiroCrew@b75544f0dbef43b7340800819b36ae6cf9fbc2bd test/test_channel.py
// (Apache-2.0), adapted to mentions written in the text.
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "@effect/vitest";

import { parseMentions, route, type RouteInput } from "./routing.ts";

const specialists = [
  { name: "coder", threadId: ThreadId.make("thread-coder") },
  { name: "reviewer", threadId: ThreadId.make("thread-reviewer") },
];

const routeOf = (input: Omit<RouteInput, "specialists">) => route({ specialists, ...input }).to;

const cases: ReadonlyArray<
  readonly [string, Omit<RouteInput, "specialists">, ReadonlyArray<string>]
> = [
  ["user, no name: the orchestrator", { from: "user", text: "Plan the release" }, ["orchestrator"]],
  ["user names a specialist", { from: "user", text: "@coder fix the build" }, ["coder"]],
  [
    "user names two members",
    { from: "user", text: "@coder and @reviewer, pair on this" },
    ["coder", "reviewer"],
  ],
  [
    "user names the orchestrator",
    { from: "user", text: "@orchestrator status?" },
    ["orchestrator"],
  ],
  [
    "an unknown name is text, so it goes to the orchestrator",
    { from: "user", text: "@nobody hello" },
    ["orchestrator"],
  ],
  ["an email is not a mention", { from: "user", text: "mail ops@coder.dev" }, ["orchestrator"]],
  [
    "user names a specialist mid-sentence: the orchestrator decides",
    { from: "user", text: "Ask @coder to fix the build" },
    ["orchestrator"],
  ],
  [
    "user leads with names, then mentions another: only the leading ones",
    { from: "user", text: "@coder, @reviewer & tell @orchestrator when done" },
    ["coder", "reviewer"],
  ],
  [
    "orchestrator names a specialist",
    { from: "orchestrator", text: "@coder take this" },
    ["coder"],
  ],
  [
    "orchestrator answering the user reaches nobody",
    { from: "orchestrator", text: "Done.", inReplyTo: ["user"] },
    [],
  ],
  [
    "specialist reply goes back to the orchestrator that asked",
    { from: "coder", text: "Fixed in abc123.", inReplyTo: ["orchestrator"] },
    ["orchestrator"],
  ],
  [
    "specialist reply to the user reaches nobody",
    { from: "coder", text: "Fixed.", inReplyTo: ["user"] },
    [],
  ],
  [
    "specialist reply goes back to the specialist that asked",
    { from: "reviewer", text: "Looks fine.", inReplyTo: ["coder"] },
    ["coder"],
  ],
  [
    "specialist names another member",
    { from: "coder", text: "@reviewer please check", inReplyTo: ["user"] },
    ["reviewer"],
  ],
  [
    "a self-mention is dropped",
    { from: "coder", text: "@coder note to self", inReplyTo: ["orchestrator"] },
    ["orchestrator"],
  ],
  [
    "a reply to an unbound asker reaches nobody",
    { from: "coder", text: "Done.", inReplyTo: ["tester"] },
    [],
  ],
];

describe("agent room routing table", () => {
  it.each(cases)("%s", (_label, input, expected) => {
    expect(routeOf(input)).toEqual(expected);
  });

  it("marks only a reply sent back to its asker as returned", () => {
    expect(
      route({ specialists, from: "coder", text: "Done.", inReplyTo: ["orchestrator"] }),
    ).toEqual({ to: ["orchestrator"], returned: true });
    expect(route({ specialists, from: "coder", text: "@orchestrator done" }).returned).toBe(false);
    // The orchestrator's answer to that returned reply names nobody, so it ends the exchange.
    expect(route({ specialists, from: "orchestrator", text: "Thanks." }).to).toEqual([]);
  });

  it("reads names case-insensitively, once each, in order", () => {
    expect(parseMentions("(@Coder) then @reviewer, @CODER again; a@b.c")).toEqual([
      "coder",
      "reviewer",
    ]);
    expect(parseMentions(`ask @${String.fromCodePoint(0x2060)}reviewer`)).toEqual(["reviewer"]);
  });
});
