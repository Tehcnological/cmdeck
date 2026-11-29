import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

/**
 * A room is its thread (the orchestrator), its named specialists, a short log, and the runs it
 * forwarded that still owe the room a reply. A forward's `requester` is who asked; it is null
 * for a reply sent back to its asker, whose answer then goes to the room only.
 */
export const ensureAgentRoomsSchema = Effect.fn("ensureAgentRoomsSchema")(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE IF NOT EXISTS agent_rooms (
    thread_id TEXT PRIMARY KEY,
    created_at INTEGER NOT NULL
  )`;
  yield* sql`CREATE TABLE IF NOT EXISTS agent_room_specialists (
    room_thread_id TEXT NOT NULL,
    name TEXT NOT NULL,
    thread_id TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (room_thread_id, name),
    UNIQUE (room_thread_id, thread_id)
  )`;
  yield* sql`CREATE INDEX IF NOT EXISTS idx_agent_room_specialists_thread
    ON agent_room_specialists(thread_id)`;
  yield* sql`CREATE TABLE IF NOT EXISTS agent_room_messages (
    id INTEGER PRIMARY KEY,
    room_thread_id TEXT NOT NULL,
    from_name TEXT NOT NULL,
    to_json TEXT NOT NULL,
    text TEXT NOT NULL,
    created_at INTEGER NOT NULL
  )`;
  yield* sql`CREATE INDEX IF NOT EXISTS idx_agent_room_messages_room
    ON agent_room_messages(room_thread_id, id)`;
  // One row per room and asker: rooms sharing a steered run each get the reply. Replaces
  // `agent_room_forwards`, whose (thread_id, run_id) key kept only the first room.
  yield* sql`DROP TABLE IF EXISTS agent_room_forwards`;
  yield* sql`CREATE TABLE IF NOT EXISTS agent_room_run_forwards (
    thread_id TEXT NOT NULL,
    run_id TEXT NOT NULL,
    room_thread_id TEXT NOT NULL,
    requester TEXT,
    created_at INTEGER NOT NULL
  )`;
  yield* sql`CREATE INDEX IF NOT EXISTS idx_agent_room_run_forwards_run
    ON agent_room_run_forwards(thread_id, run_id)`;
});
