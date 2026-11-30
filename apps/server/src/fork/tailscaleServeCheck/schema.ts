import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

/** Idempotent; called from `ForkSchema.ts`. Serve routes CMDeck added on request, so it can take them back. */
export const ensureTailscaleServeCheckSchema = Effect.fn("ensureTailscaleServeCheckSchema")(
  function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`CREATE TABLE IF NOT EXISTS tailscale_serve_added_routes (
      serve_port INTEGER PRIMARY KEY,
      local_host TEXT NOT NULL,
      local_port INTEGER NOT NULL
    )`;
  },
);
