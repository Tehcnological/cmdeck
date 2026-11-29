import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

/**
 * Skill proposals, the skills CMDeck wrote from them and the ones those replaced, and how
 * many tool calls each thread had at its last pass, so an unchanged thread is not read again.
 */
export const ensureSkillProposalsSchema = Effect.fn("ensureSkillProposalsSchema")(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE IF NOT EXISTS skill_proposals (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    thread_id TEXT NOT NULL,
    name TEXT NOT NULL,
    description TEXT NOT NULL,
    content TEXT NOT NULL,
    status TEXT NOT NULL,
    created_at TEXT NOT NULL,
    target TEXT,
    path TEXT,
    archive_path TEXT,
    last_used_at TEXT
  )`;
  // 1 for a skill an approval moved aside: someone else's, so the unused-skill sweep skips it.
  const columns = yield* sql<{ name: string }>`PRAGMA table_info(skill_proposals)`;
  if (!columns.some((column) => column.name === "replaced")) {
    yield* sql`ALTER TABLE skill_proposals ADD COLUMN replaced INTEGER NOT NULL DEFAULT 0`;
  }
  yield* sql`CREATE TABLE IF NOT EXISTS skill_proposal_threads (
    thread_id TEXT PRIMARY KEY,
    tool_count INTEGER NOT NULL,
    proposed_at TEXT NOT NULL
  )`;
});
