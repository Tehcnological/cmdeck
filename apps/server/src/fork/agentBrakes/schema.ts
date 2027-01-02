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
  // Root coordination chain each agent-driven run belongs to; a run not listed starts a new chain.
  yield* sql`CREATE TABLE IF NOT EXISTS agent_brake_run_chains (
    thread_id TEXT NOT NULL,
    run_id TEXT NOT NULL,
    chain_id TEXT NOT NULL,
    recorded_at INTEGER NOT NULL,
    PRIMARY KEY (thread_id, run_id)
  )`;
  // Per-chain coordination message and spawn counts for a single user-initiated root task.
  yield* sql`CREATE TABLE IF NOT EXISTS agent_brake_chains (
    chain_id TEXT PRIMARY KEY,
    message_count INTEGER NOT NULL DEFAULT 0,
    spawn_count INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL
  )`;
  // Directed sender->target counts inside one coordination chain, for reply-loop cycle detection.
  yield* sql`CREATE TABLE IF NOT EXISTS agent_brake_chain_edges (
    chain_id TEXT NOT NULL,
    sender TEXT NOT NULL,
    target TEXT NOT NULL,
    edge_count INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (chain_id, sender, target)
  )`;
  // Thread-level depth floor for threads spawned without an initial run (e.g. empty create_threads
  // / t3_thread_launch), so a follow-up t3_thread_send cannot launder the spawned depth back to D.
  yield* sql`CREATE TABLE IF NOT EXISTS agent_brake_thread_depths (
    thread_id TEXT PRIMARY KEY,
    hop INTEGER NOT NULL,
    chain_id TEXT NOT NULL,
    recorded_at INTEGER NOT NULL
  )`;
});
