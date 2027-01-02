import { describe, expect, it } from "vite-plus/test";

import { parseAgentBrakeLimit } from "./agentBrakes.logic";

describe("parseAgentBrakeLimit", () => {
  it("accepts whole numbers inside each limit's range", () => {
    expect(parseAgentBrakeLimit("maxHops", " 6 ")).toBe(6);
    expect(parseAgentBrakeLimit("maxChainMessages", "24")).toBe(24);
    expect(parseAgentBrakeLimit("maxChainSpawns", "16")).toBe(16);
    expect(parseAgentBrakeLimit("wakeCooldownSeconds", "0")).toBe(0);
    expect(parseAgentBrakeLimit("dailySpawnBudget", "10000")).toBe(10_000);
  });

  it("refuses values a limit cannot take", () => {
    expect(parseAgentBrakeLimit("maxHops", "0")).toBeNull();
    expect(parseAgentBrakeLimit("maxHops", "21")).toBeNull();
    expect(parseAgentBrakeLimit("maxChainMessages", "0")).toBeNull();
    expect(parseAgentBrakeLimit("maxChainMessages", "201")).toBeNull();
    expect(parseAgentBrakeLimit("maxChainSpawns", "0")).toBeNull();
    expect(parseAgentBrakeLimit("maxChainSpawns", "201")).toBeNull();
    expect(parseAgentBrakeLimit("wakeCooldownSeconds", "601")).toBeNull();
    expect(parseAgentBrakeLimit("dailySpawnBudget", "0")).toBeNull();
    expect(parseAgentBrakeLimit("dailySpawnBudget", "2.5")).toBeNull();
    expect(parseAgentBrakeLimit("dailySpawnBudget", "")).toBeNull();
  });
});
