import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

/** Launch settings per engine. Kept out of settings, so only `providers:manage` can set what runs. */
export const ensureLocalEnginesSchema = Effect.fn("ensureLocalEnginesSchema")(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE IF NOT EXISTS local_engine_configs (
    kind TEXT PRIMARY KEY,
    config_json TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`;
});
