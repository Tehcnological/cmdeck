import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

const Between = (minimum: number, maximum: number) =>
  Schema.Int.check(Schema.isBetween({ minimum, maximum }));

export const AGENT_BRAKE_LIMITS = {
  maxHops: { minimum: 1, maximum: 20 },
  maxChainMessages: { minimum: 1, maximum: 200 },
  maxChainSpawns: { minimum: 1, maximum: 200 },
  wakeCooldownSeconds: { minimum: 0, maximum: 600 },
  dailySpawnBudget: { minimum: 1, maximum: 10_000 },
} as const;

export const DEFAULT_AGENT_BRAKES = {
  maxHops: 6,
  maxChainMessages: 24,
  maxChainSpawns: 16,
  wakeCooldownSeconds: 30,
  dailySpawnBudget: 200,
} as const;

const limit = (key: keyof typeof AGENT_BRAKE_LIMITS) =>
  Between(AGENT_BRAKE_LIMITS[key].minimum, AGENT_BRAKE_LIMITS[key].maximum);

/**
 * How far agents may drive each other: recursive delegation depth, per-chain coordination and
 * spawn budgets, how often one agent may wake the same idle thread, and how many threads agents
 * may start a day. Always on; ordinary cross-thread corroboration carries depth without consuming
 * it and is bounded by cycle detection and per-chain budgets instead.
 */
export const AgentBrakesSettings = Schema.Struct({
  /** Longest recursive chain of agent delegations and thread launches; a direct spawn is depth 1. */
  maxHops: limit("maxHops").pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_AGENT_BRAKES.maxHops)),
  ),
  /** Cross-thread coordination messages allowed within one user-initiated chain. */
  maxChainMessages: limit("maxChainMessages").pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_AGENT_BRAKES.maxChainMessages)),
  ),
  /** Delegated workers and thread launches allowed within one user-initiated chain. */
  maxChainSpawns: limit("maxChainSpawns").pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_AGENT_BRAKES.maxChainSpawns)),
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
  maxChainMessages: Schema.optionalKey(limit("maxChainMessages")),
  maxChainSpawns: Schema.optionalKey(limit("maxChainSpawns")),
  wakeCooldownSeconds: Schema.optionalKey(limit("wakeCooldownSeconds")),
  dailySpawnBudget: Schema.optionalKey(limit("dailySpawnBudget")),
});
