import * as SourceControlRateLimit from "@t3tools/source-control-core/server/SourceControlRateLimit";
import * as Effect from "effect/Effect";

/**
 * Background GitHub reads stop at a reserve of each quota (GitHubQuota) that interactive calls may
 * spend. Agents are told to use CMDeck's pull request and issue tools instead of `gh`, so an MCP
 * tool call is an agent's own GitHub call, the one the reserve is kept for.
 */
export const asAgentCall = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(Effect.provideService(SourceControlRateLimit.Interactive, true));

/** Workflow reads poll unattended, even in a run an agent started from a tool call. */
export const asBackgroundRead = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(Effect.provideService(SourceControlRateLimit.Interactive, false));
