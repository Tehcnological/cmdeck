import { describe, expect, it } from "@effect/vitest";
import type { ClientActivityLease } from "@t3tools/contracts/background";
import { AuthSessionId, RpcClientId } from "@t3tools/contracts/baseSchemas";
import * as DateTime from "effect/DateTime";

import {
  anyFocused,
  decide,
  type PushContext,
  type PushDecision,
  THREAD_COOLDOWN_MS,
} from "./policy.ts";

const NOW = 1_000_000;
const base: PushContext = { now: NOW, lastPushedAt: undefined, focused: false, stillPending: null };

describe("decide", () => {
  const table: ReadonlyArray<readonly [string, Partial<PushContext>, PushDecision]> = [
    ["a first push for a thread", {}, "send"],
    ["a needs-input request still waiting", { stillPending: true }, "send"],
    ["a needs-input request answered during the threshold", { stillPending: false }, "answered"],
    ["a CMDeck window in front and focused", { focused: true }, "focused"],
    ["focused, for a request still waiting", { focused: true, stillPending: true }, "focused"],
    ["the same thread pushed a moment ago", { lastPushedAt: NOW - 1_000 }, "cooldown"],
    [
      "the same thread just inside the cooldown",
      { lastPushedAt: NOW - THREAD_COOLDOWN_MS + 1 },
      "cooldown",
    ],
    [
      "the same thread once the cooldown is over",
      { lastPushedAt: NOW - THREAD_COOLDOWN_MS },
      "send",
    ],
    [
      "answered beats every other rule",
      { stillPending: false, focused: true, lastPushedAt: NOW },
      "answered",
    ],
    ["focused beats the cooldown", { focused: true, lastPushedAt: NOW }, "focused"],
  ];
  it.each(table)("%s", (_name, context, expected) => {
    expect(decide({ ...base, ...context })).toBe(expected);
  });
});

describe("anyFocused", () => {
  const lease = (state: Pick<ClientActivityLease, "visible" | "focused" | "recentlyInteracted">) =>
    ({
      sessionId: AuthSessionId.make("session"),
      rpcClientId: RpcClientId.make(1),
      clientId: "client",
      clientKind: "web",
      scopes: [],
      updatedAt: DateTime.makeUnsafe(0),
      expiresAt: DateTime.makeUnsafe(45_000),
      ...state,
    }) satisfies ClientActivityLease;

  it("counts a visible, focused window someone used lately", () => {
    expect(anyFocused([lease({ visible: true, focused: true, recentlyInteracted: true })])).toBe(
      true,
    );
  });

  it("ignores a hidden tab, a window in the background and one left unattended", () => {
    expect(
      anyFocused([
        lease({ visible: false, focused: true, recentlyInteracted: true }),
        lease({ visible: true, focused: false, recentlyInteracted: true }),
        lease({ visible: true, focused: true, recentlyInteracted: false }),
      ]),
    ).toBe(false);
    expect(anyFocused([])).toBe(false);
  });
});
