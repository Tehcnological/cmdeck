import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

/** Idempotent; called from `ForkSchema.ts`. One row per thread: its latest turn's sizes, no text. */
export const ensureContextBreakdownSchema = Effect.fn("ensureContextBreakdownSchema")(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE IF NOT EXISTS context_breakdowns (
    thread_id TEXT PRIMARY KEY,
    run_id TEXT NOT NULL,
    recorded_at TEXT NOT NULL,
    parts_json TEXT NOT NULL
  )`;
});
