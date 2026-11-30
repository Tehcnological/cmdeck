import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

/** Idempotent; called from `ForkSchema.ts`. */
export const ensureMonitoringSchema = Effect.fn("ensureMonitoringSchema")(function* () {
  const sql = yield* SqlClient.SqlClient;
  // A monitor loop is a scheduled task bound to its thread; this row holds its budget and memory.
  // `task_created_at` ties it to the task row, so a task recreated with the same id is not a loop.
  yield* sql`CREATE TABLE IF NOT EXISTS monitor_loops (
    task_id TEXT PRIMARY KEY,
    task_created_at TEXT NOT NULL,
    thread_id TEXT NOT NULL,
    mode TEXT NOT NULL,
    every_ms INTEGER NOT NULL,
    max_cycles INTEGER NOT NULL,
    cycles INTEGER NOT NULL DEFAULT 0,
    expires_at INTEGER NOT NULL,
    stop_sentinel TEXT,
    last_output_hash TEXT,
    pending_output_hash TEXT,
    stopped_reason TEXT,
    stopped_at INTEGER,
    created_at INTEGER NOT NULL
  )`;
  yield* sql`CREATE INDEX IF NOT EXISTS monitor_loops_thread_idx ON monitor_loops(thread_id)`;
  // A wake's output stays pending until its run settles; tables made before that lack the column.
  const loopColumns = yield* sql<{ name: string }>`PRAGMA table_info(monitor_loops)`;
  if (!loopColumns.some((column) => column.name === "pending_output_hash")) {
    yield* sql`ALTER TABLE monitor_loops ADD COLUMN pending_output_hash TEXT`;
  }
  // Runs an agent closed with nothing_to_report: no one is notified about them.
  yield* sql`CREATE TABLE IF NOT EXISTS quiet_turns (
    thread_id TEXT NOT NULL,
    run_id TEXT NOT NULL,
    note TEXT,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (thread_id, run_id)
  )`;
  // The last known state of each heartbeat check, so a restart does not alert again.
  yield* sql`CREATE TABLE IF NOT EXISTS heartbeat_checks (
    check_key TEXT PRIMARY KEY,
    kind TEXT NOT NULL,
    label TEXT NOT NULL,
    up INTEGER NOT NULL,
    since INTEGER NOT NULL,
    checked_at INTEGER NOT NULL,
    detail TEXT
  )`;
  // Autonomous runs the loop detector stopped (WI-4.08): why, never what the tools returned.
  yield* sql`CREATE TABLE IF NOT EXISTS loop_pauses (
    thread_id TEXT NOT NULL,
    run_id TEXT NOT NULL,
    pattern TEXT NOT NULL,
    repetitions INTEGER NOT NULL,
    tool TEXT,
    scheduled_task_id TEXT,
    paused_at INTEGER NOT NULL,
    cleared_at INTEGER,
    PRIMARY KEY (thread_id, run_id)
  )`;
});
