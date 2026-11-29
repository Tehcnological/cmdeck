import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

/** Idempotent; called from `ForkSchema.ts`. */
export const ensureClaudeProjectTrustSchema = Effect.fn("ensureClaudeProjectTrustSchema")(
  function* () {
    const sql = yield* SqlClient.SqlClient;
    // Same table as upstream's migration 120 (pingdotgg/t3code#43157), which creates it later with
    // IF NOT EXISTS too, so a database that already has it from here is left as it is.
    yield* sql`CREATE TABLE IF NOT EXISTS claude_trusted_projects (
      project_id TEXT PRIMARY KEY,
      trusted_at TEXT NOT NULL
    )`;
    yield* sql`CREATE TABLE IF NOT EXISTS cmdeck_claude_trust_settings (
      project_id TEXT PRIMARY KEY,
      settings_hash TEXT NOT NULL
    )`;
  },
);
