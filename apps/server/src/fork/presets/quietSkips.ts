import * as DateTime from "effect/DateTime";
import type * as SqlClient from "effect/sql/SqlClient";

// The Code Review sweep skips every few minutes when nothing changed, which buries real runs.
const QUIET = ["code-review-sweep"];
// `prunable` is given the time an hour before now (the engine's PRUNE_AFTER). A quiet skip waits
// only a minute, since the engine may still be finishing a run just after it records the end.
const QUIET_AFTER_HOUR = { minutes: 59 };

/** Workflows whose skipped runs are not kept: deleted once the engine lets go of them. */
export const skipsQuietly = (workflow: string) => QUIET.includes(workflow);

/** Ended before `before`, or a quiet workflow's top-level skip that ended a minute ago. */
export const prunableEnd = (sql: SqlClient.SqlClient, before: string) => {
  const settled = DateTime.formatIso(DateTime.add(DateTime.makeUnsafe(before), QUIET_AFTER_HOUR));
  return sql`(ended_at < ${before} OR (ended_at < ${settled} AND status = 'skipped'
    AND parent_run_id IS NULL AND ${sql.in("workflow", QUIET)}))`;
};
