// Cases ported from OpenHands software-agent-sdk@7cfef13a0aaf967d192b1db5e01ace609863dcce
// tests/cross/test_stuck_detector.py and clients/typescript/src/__tests__/stuck-detector.test.ts (MIT).
import { describe, expect, it } from "@effect/vitest";

import {
  detectStuck,
  type LoopEvent,
  MAX_EVENTS_TO_SCAN,
  STUCK_THRESHOLDS,
} from "./stuckDetector.ts";

let calls = 0;
const user: LoopEvent = { kind: "user_message" };
const agent: LoopEvent = { kind: "agent_message" };
const compaction: LoopEvent = { kind: "condensation" };

/** One terminal call and its result, as two events with a fresh call id. */
const call = (command: string, result: string, kind: "observation" | "error" = "observation") => {
  const callId = `call_${calls++}`;
  return [
    { kind: "action", callId, tool: "terminal", key: command },
    { kind, callId, tool: "terminal", key: result },
  ] satisfies Array<LoopEvent>;
};
const repeat = (times: number, make: () => ReadonlyArray<LoopEvent>) =>
  Array.from({ length: times }, make).flat();

describe("detectStuck", () => {
  it("keeps the OpenHands defaults", () => {
    expect(STUCK_THRESHOLDS).toMatchObject({
      actionObservation: 4,
      actionError: 3,
      monologue: 3,
      alternatingPattern: 6,
    });
    expect(MAX_EVENTS_TO_SCAN).toBe(20);
  });

  it("history too short", () => {
    expect(detectStuck([user, ...call("ls", "file1.txt\nfile2.txt")])).toBeNull();
    expect(detectStuck([])).toBeNull();
  });

  it("uses only the recent event window", () => {
    const old = Array.from({ length: 50 }, () => user);
    const history = [
      ...old,
      user,
      ...repeat(4, () => call("ls", "file1.txt\nfile2.txt")),
      agent,
      agent,
      agent,
    ];
    expect(detectStuck(history)?.pattern).toBe("action_observation");
    // The same loop pushed out of the last 20 events is not seen.
    const distinct = Array.from({ length: 7 }, (_, index) => call(`cmd${index}`, "out")).flat();
    expect(detectStuck([...history, ...distinct])).toBeNull();
  });

  it("detects a loop without a recent user message", () => {
    const history = [
      ...Array.from({ length: 12 }, () => agent),
      ...repeat(4, () => call("ls", "file1.txt\nfile2.txt")),
    ];
    expect(detectStuck(history)?.pattern).toBe("action_observation");
  });

  it("is not stuck below 4 repeated action-observation pairs", () => {
    expect(detectStuck([user, ...repeat(3, () => call("ls", "file1.txt"))])).toBeNull();
  });

  it("is stuck at 4 repeated action-observation pairs", () => {
    expect(detectStuck([user, ...repeat(4, () => call("ls", "file1.txt"))])).toEqual({
      pattern: "action_observation",
      repetitions: 4,
      tool: "terminal",
    });
  });

  it("repeating action errors: the fourth failure in a row is stuck", () => {
    const failing = () => call("invalid_command", "Command 'invalid_command' not found", "error");
    // Errors that differ in text still count: OpenHands compares only the calls.
    const history: Array<LoopEvent> = [user, ...repeat(3, failing)];
    expect(detectStuck(history)).toBeNull();
    history.push(...call("invalid_command", "Command not found again", "error"));
    expect(detectStuck(history)).toEqual({
      pattern: "action_error",
      repetitions: 4,
      tool: "terminal",
    });
  });

  it("a success breaks an error streak", () => {
    const failing = () => call("make", "error 2", "error");
    expect(
      detectStuck([user, ...repeat(2, failing), ...call("make", "ok"), ...repeat(2, failing)]),
    ).toBeNull();
  });

  it("agent monologue", () => {
    expect(detectStuck([user, agent, agent])).toBeNull();
    expect(detectStuck([user, agent, agent, agent])).toEqual({
      pattern: "monologue",
      repetitions: 3,
      tool: null,
    });
    // Compactions do not break a monologue; a tool call does.
    expect(detectStuck([user, agent, compaction, agent, agent])?.pattern).toBe("monologue");
    expect(detectStuck([user, agent, ...call("ls", "a"), agent, agent])).toBeNull();
  });

  it("a user message interrupts a monologue", () => {
    expect(detectStuck([user, agent, agent, user, agent, agent])).toBeNull();
  });

  it("different actions are not stuck", () => {
    const history = [user, ...["ls", "pwd", "whoami", "date"].flatMap((c) => call(c, `out ${c}`))];
    expect(detectStuck(history)).toBeNull();
  });

  it("resets after a user message", () => {
    const history: Array<LoopEvent> = [user, ...repeat(4, () => call("ls", "file1.txt"))];
    expect(detectStuck(history)).not.toBeNull();
    history.push(user);
    expect(detectStuck(history)).toBeNull();
  });

  it("detects an alternating A-B-A-B pattern", () => {
    const history = [
      user,
      ...repeat(3, () => [...call("cmd1", "output1"), ...call("cmd2", "output2")]),
    ];
    expect(detectStuck(history)).toEqual({ pattern: "alternating", repetitions: 6, tool: null });
  });

  it("detects compactions in a row", () => {
    expect(detectStuck([user, ...call("ls", "a"), compaction, compaction])).toBeNull();
    expect(detectStuck([user, ...call("ls", "a"), compaction, compaction, compaction])).toEqual({
      pattern: "context_window",
      repetitions: 3,
      tool: null,
    });
  });
});
