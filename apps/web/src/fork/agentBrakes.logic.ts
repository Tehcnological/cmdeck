import { AGENT_BRAKE_LIMITS, type AgentBrakesSettings } from "@t3tools/contracts/fork";

export type AgentBrakeKey = keyof AgentBrakesSettings;

/** A typed limit as the setting stores it, or null when it is not a whole number in range. */
export function parseAgentBrakeLimit(key: AgentBrakeKey, draft: string): number | null {
  const trimmed = draft.trim();
  if (!/^\d{1,5}$/u.test(trimmed)) return null;
  const value = Number(trimmed);
  const { minimum, maximum } = AGENT_BRAKE_LIMITS[key];
  return value >= minimum && value <= maximum ? value : null;
}
