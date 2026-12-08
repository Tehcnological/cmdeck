import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

/** A new-thread draft's subagent cap, by the id its thread will have: `off` or a number. */
export const ensureAgentDisciplineSchema = Effect.fn("ensureAgentDisciplineSchema")(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE IF NOT EXISTS draft_subagent_caps (
    thread_id TEXT PRIMARY KEY,
    cap TEXT NOT NULL
  )`;
});
