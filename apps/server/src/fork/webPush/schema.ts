import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

/** Idempotent; called from `ForkSchema.ts`. The channel itself is a notification channel. */
export const ensureWebPushSchema = Effect.fn("ensureWebPushSchema")(function* () {
  const sql = yield* SqlClient.SqlClient;
  // One browser's subscription, bound to the auth session that made it: revoking or expiring the
  // session stops delivery to it.
  yield* sql`CREATE TABLE IF NOT EXISTS web_push_subscriptions (
    endpoint TEXT PRIMARY KEY,
    session_id TEXT NOT NULL,
    p256dh TEXT NOT NULL,
    auth TEXT NOT NULL,
    created_at INTEGER NOT NULL
  )`;
});
