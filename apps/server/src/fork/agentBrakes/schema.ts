import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

/** Idempotent; called from `ForkSchema.ts`. Brake state only, never an orchestration event. */
export const ensureAgentBrakesSchema = Effect.fn("ensureAgentBrakesSchema")(function* () {
  const sql = yield* SqlClient.SqlClient;
  // The hop a run was started or steered at by another agent; a run not listed is at hop 0.
  yield* sql`CREATE TABLE IF NOT EXISTS agent_brake_hops (
    thread_id TEXT NOT NULL,
    run_id TEXT NOT NULL,
    hop INTEGER NOT NULL,
    recorded_at INTEGER NOT NULL,
    PRIMARY KEY (thread_id, run_id)
  )`;
  // The last wake each sender gave each target, for the wake cooldown.
  yield* sql`CREATE TABLE IF NOT EXISTS agent_brake_wakes (
    sender TEXT NOT NULL,
    target TEXT NOT NULL,
    woke_at INTEGER NOT NULL,
    PRIMARY KEY (sender, target)
  )`;
  // Threads agents started per UTC day.
  yield* sql`CREATE TABLE IF NOT EXISTS agent_brake_spawns (
    day TEXT PRIMARY KEY,
    count INTEGER NOT NULL
  )`;
  // Forwarded spawns already charged, by request key, so their retries are not charged again.
  yield* sql`CREATE TABLE IF NOT EXISTS agent_brake_forwarded (
    request_key TEXT PRIMARY KEY,
    charged_at INTEGER NOT NULL
  )`;
});
