import { describe, expect, it } from "vite-plus/test";

import { formatUsageHistoryRetention, parseUsageHistoryRetention } from "./usageSettings.logic";

describe("usage history retention", () => {
  it.each([
    ["365", 365],
    [" 1 ", 1],
    ["", "unlimited"],
    ["0", null],
    ["-5", null],
    ["1.5", null],
    ["30d", null],
    ["99999999999999999999", null],
  ])("reads %j as %j", (text, expected) => {
    expect(parseUsageHistoryRetention(text)).toBe(expected);
  });

  it("shows forever as an empty field", () => {
    expect(formatUsageHistoryRetention("unlimited")).toBe("");
    expect(formatUsageHistoryRetention(92)).toBe("92");
  });
});
