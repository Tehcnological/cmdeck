export type UsageHistoryRetention = number | "unlimited";

export const DEFAULT_USAGE_HISTORY_RETENTION_DAYS = 92;

export const formatUsageHistoryRetention = (value: UsageHistoryRetention) =>
  value === "unlimited" ? "" : String(value);

/** Whole days of 1 or more, as the settings schema takes them; empty keeps history forever. */
export function parseUsageHistoryRetention(text: string): UsageHistoryRetention | null {
  const trimmed = text.trim();
  if (trimmed === "") return "unlimited";
  if (!/^\d+$/.test(trimmed)) return null;
  const days = Number(trimmed);
  return Number.isSafeInteger(days) && days > 0 ? days : null;
}
