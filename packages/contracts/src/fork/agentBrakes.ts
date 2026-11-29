import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

const Between = (minimum: number, maximum: number) =>
  Schema.Int.check(Schema.isBetween({ minimum, maximum }));

export const AGENT_BRAKE_LIMITS = {
  maxHops: { minimum: 1, maximum: 20 },
  wakeCooldownSeconds: { minimum: 0, maximum: 600 },
  dailySpawnBudget: { minimum: 1, maximum: 10_000 },
} as const;

export const DEFAULT_AGENT_BRAKES = {
  maxHops: 4,
  wakeCooldownSeconds: 30,
  dailySpawnBudget: 200,
} as const;

const limit = (key: keyof typeof AGENT_BRAKE_LIMITS) =>
  Between(AGENT_BRAKE_LIMITS[key].minimum, AGENT_BRAKE_LIMITS[key].maximum);

/**
 * How far agents may drive each other: a chain of agent-to-agent messages and delegations, how
 * often one agent may wake the same idle thread, and how many threads agents may start a day.
 * Always on; the defaults leave ordinary delegation and presets alone.
 */
export const AgentBrakesSettings = Schema.Struct({
  /** Longest chain of agent-to-agent sends and delegations; a direct one is hop 1. */
  maxHops: limit("maxHops").pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_AGENT_BRAKES.maxHops)),
  ),
  /** Seconds between two wakes of one idle thread by the same sender. 0 turns it off. */
  wakeCooldownSeconds: limit("wakeCooldownSeconds").pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_AGENT_BRAKES.wakeCooldownSeconds)),
  ),
  /** Threads agents may start per UTC day in this environment (delegations and launches). */
  dailySpawnBudget: limit("dailySpawnBudget").pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_AGENT_BRAKES.dailySpawnBudget)),
  ),
});
export type AgentBrakesSettings = typeof AgentBrakesSettings.Type;

export const AgentBrakesSettingsPatch = Schema.Struct({
  maxHops: Schema.optionalKey(limit("maxHops")),
  wakeCooldownSeconds: Schema.optionalKey(limit("wakeCooldownSeconds")),
  dailySpawnBudget: Schema.optionalKey(limit("dailySpawnBudget")),
});
