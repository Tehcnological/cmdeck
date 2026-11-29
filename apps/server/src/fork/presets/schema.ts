import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

/**
 * Idempotent; called from `ForkSchema.ts`. Per preset file: the hash of the bytes CMDeck last wrote,
 * to tell an older bundled version from one a person edited, and the bundled hash a person kept theirs over.
 */
export const ensureWorkflowPresetsSchema = Effect.fn("ensureWorkflowPresetsSchema")(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE IF NOT EXISTS workflow_presets (
    path TEXT PRIMARY KEY,
    installed_sha256 TEXT,
    kept_sha256 TEXT
  )`;
});
