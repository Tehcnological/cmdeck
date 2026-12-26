import type { LoopPause } from "@t3tools/contracts/fork";
import { describe, expect, it } from "vite-plus/test";

import { loopPauseReason } from "./loopPause.logic";
import { isLoopPauseAlert } from "./loopPauses";

const pause = (fields: Partial<LoopPause>) =>
  ({
    threadId: "thread:a",
    runId: "run:a",
    pattern: "action_observation",
    repetitions: 4,
    tool: "command",
    scheduledTaskId: null,
    pausedAt: 1,
    ...fields,
  }) as LoopPause;

describe("loopPauseReason", () => {
  it("names the pattern, the tool and the count", () => {
    expect(loopPauseReason(pause({}))).toBe(
      "The same command call returned the same result 4 times in a row.",
    );
    expect(loopPauseReason(pause({ pattern: "action_error", repetitions: 5 }))).toBe(
      "The same command call failed 5 times in a row.",
    );
    expect(loopPauseReason(pause({ pattern: "monologue", repetitions: 3, tool: null }))).toBe(
      "The agent sent 3 messages in a row without doing anything.",
    );
    expect(loopPauseReason(pause({ pattern: "context_window", repetitions: 3 }))).toBe(
      "The context was compacted 3 times in a row.",
    );
  });

  it("recognizes the pause alert", () => {
    expect(isLoopPauseAlert("loop-pause:run:a")).toBe(true);
    expect(isLoopPauseAlert("approval-policy:x")).toBe(false);
  });
});
