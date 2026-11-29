import { describe, expect, it } from "vite-plus/test";

import { breakdownRevision, summarizeContextBreakdown } from "./contextBreakdown.logic";

describe("summarizeContextBreakdown", () => {
  it("orders rows like the prompt and totals characters without bytes", () => {
    const { rows, chars } = summarizeContextBreakdown([
      { category: "attachments", items: 2, size: 5_000, unit: "bytes" },
      { category: "memory", items: 3, size: 400, unit: "chars" },
      { category: "framing", items: 1, size: 150, unit: "chars" },
      { category: "workingRules", items: 2, size: 250, unit: "chars" },
    ]);
    expect(rows.map((row) => row.category)).toEqual([
      "workingRules",
      "memory",
      "framing",
      "attachments",
    ]);
    expect(chars).toBe(800);
  });

  it("is empty for a turn CMDeck added nothing to", () => {
    expect(summarizeContextBreakdown([])).toEqual({ rows: [], chars: 0 });
  });
});

describe("breakdownRevision", () => {
  it("changes when a turn starts and when it settles, with or without a usage report", () => {
    const running = breakdownRevision({ runId: "run-2", status: "running" });
    expect(breakdownRevision(null)).not.toBe(running);
    expect(breakdownRevision({ runId: "run-1", status: "completed" })).not.toBe(running);
    expect(breakdownRevision({ runId: "run-2", status: "completed" })).not.toBe(running);
    expect(breakdownRevision({ runId: "run-2", status: "running" })).toBe(running);
  });
});
