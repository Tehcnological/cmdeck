// @effect-diagnostics nodeBuiltinImport:off
import * as NodeCrypto from "node:crypto";

import type { ClaudeProjectCommand, ProjectId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";

/**
 * CMDeck ties trust to what the project's settings would run when the person trusted it: hooks,
 * helper commands, `.mcp.json` servers and `env`. Anything else (CLAUDE.md, deny and ask rules,
 * skills, commands, agents) is not in the list, so changing it never asks again.
 */
const settingsHash = (commands: ReadonlyArray<ClaudeProjectCommand>) =>
  NodeCrypto.createHash("sha256")
    .update(
      JSON.stringify(
        commands.map(({ kind, source, event, matcher, detail }) => [
          kind,
          source,
          event,
          matcher ?? null,
          detail,
        ]),
      ),
    )
    .digest("hex");

/** Downgrades `trusted` to `untrusted` when the settings no longer hash to what was trusted. */
export const recheck =
  (sql: SqlClient.SqlClient, projectId: ProjectId, commands: ReadonlyArray<ClaudeProjectCommand>) =>
  (status: "trusted" | "untrusted") =>
    status === "untrusted"
      ? Effect.succeed(status)
      : sql<{ readonly settingsHash: string }>`
          SELECT settings_hash AS "settingsHash" FROM cmdeck_claude_trust_settings
          WHERE project_id = ${projectId}
        `.pipe(
          // No row, as for trust recorded before CMDeck kept one, counts as changed.
          Effect.map(([row]) =>
            row?.settingsHash === settingsHash(commands) ? status : ("untrusted" as const),
          ),
        );

/** Records what was trusted, or forgets it on revoke. */
export const record = (
  sql: SqlClient.SqlClient,
  projectId: ProjectId,
  commands: ReadonlyArray<ClaudeProjectCommand> | null,
) =>
  commands === null
    ? sql`DELETE FROM cmdeck_claude_trust_settings WHERE project_id = ${projectId}`
    : sql`
        INSERT INTO cmdeck_claude_trust_settings (project_id, settings_hash)
        VALUES (${projectId}, ${settingsHash(commands)})
        ON CONFLICT (project_id) DO UPDATE SET settings_hash = excluded.settings_hash
      `;

/** Names what an untrusted session left out, for the thread notice. Env values stay out of it. */
export const leftOutList = (commands: ReadonlyArray<ClaudeProjectCommand>) =>
  `Left out: ${commands
    .map((command) => {
      switch (command.kind) {
        case "hook":
          return `${command.event} hook \`${command.detail}\``;
        case "helper":
          return `helper ${command.event}`;
        case "mcp":
          return `MCP server ${command.event}`;
        case "env":
          return `env ${command.event}`;
      }
    })
    .join(", ")}.`;
