// @effect-diagnostics nodeBuiltinImport:off
import * as NodeCrypto from "node:crypto";

import {
  type ClaudeProjectCommand,
  ClaudeProjectTrustError,
  type ProjectId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";
import type * as SqlClient from "effect/sql/SqlClient";

type Settings = Readonly<Record<string, unknown>>;

/** A file that is there but is not JSON even to Claude Code's lenient reading: what it runs is unknown. */
export class Unreadable {
  readonly file: string;
  readonly text: string;
  constructor(file: string, text: string) {
    this.file = file;
    this.text = text;
  }
}

export const readable = (file: Settings | Unreadable | undefined) =>
  file instanceof Unreadable ? undefined : file;

/** An unreadable file is listed as something that may run, with the start of what it holds. */
export const listUnreadable = (
  source: ClaudeProjectCommand["source"],
  file: Settings | Unreadable | undefined,
): ReadonlyArray<ClaudeProjectCommand> =>
  file instanceof Unreadable
    ? [{ kind: "unreadable", source, event: file.file, detail: file.text.slice(0, 2000) }]
    : [];

const canonical = (value: unknown): unknown =>
  Array.isArray(value)
    ? value.map(canonical)
    : Predicate.isObject(value)
      ? Object.fromEntries(
          Object.keys(value)
            .sort()
            .map((key) => [key, canonical((value as Settings)[key])]),
        )
      : value;

/**
 * CMDeck ties trust to what the project's settings would run when the person trusted it: the
 * complete hooks, helper commands, `env` and `.mcp.json` servers as the files hold them, not the
 * list shown, so a server's `env`, headers or argument boundaries count too. Anything else
 * (CLAUDE.md, deny and ask rules, skills, commands, agents) is left out, so changing it never asks again.
 */
export const fingerprint = (
  helperKeys: ReadonlyArray<string>,
  settings: ReadonlyArray<Settings | Unreadable | undefined>,
  mcp: Settings | Unreadable | undefined,
) => {
  const runs = (file: Settings | Unreadable | undefined, pick: (file: Settings) => unknown) =>
    file === undefined ? null : file instanceof Unreadable ? { unreadable: file.text } : pick(file);
  return NodeCrypto.createHash("sha256")
    .update(
      JSON.stringify(
        canonical({
          settings: settings.map((file) =>
            runs(file, (read) => ({
              hooks: read.hooks,
              env: read.env,
              ...Object.fromEntries(helperKeys.map((key) => [key, read[key]])),
            })),
          ),
          mcp: runs(mcp, (read) => read.mcpServers),
        }),
      ),
    )
    .digest("hex");
};

/** Downgrades `trusted` to `untrusted` when the settings no longer hash to what was trusted. */
export const recheck =
  (sql: SqlClient.SqlClient, projectId: ProjectId, current: string) =>
  (status: "trusted" | "untrusted") =>
    status === "untrusted"
      ? Effect.succeed(status)
      : sql<{ readonly settingsHash: string }>`
          SELECT settings_hash AS "settingsHash" FROM cmdeck_claude_trust_settings
          WHERE project_id = ${projectId}
        `.pipe(
          // No row, as for trust recorded before CMDeck kept one, counts as changed.
          Effect.map(([row]) => (row?.settingsHash === current ? status : ("untrusted" as const))),
        );

/** Trust covers what the person reviewed, so it is refused when the folder changed since. */
export const requireReviewed = (reviewed: string | undefined, current: string) =>
  reviewed === current
    ? Effect.void
    : Effect.fail(
        new ClaudeProjectTrustError({
          detail: "The settings changed since you reviewed them. Review them again to trust them.",
        }),
      );

/** Records what was trusted, or forgets it on revoke. */
export const record = (sql: SqlClient.SqlClient, projectId: ProjectId, current: string | null) =>
  current === null
    ? sql`DELETE FROM cmdeck_claude_trust_settings WHERE project_id = ${projectId}`
    : sql`
        INSERT INTO cmdeck_claude_trust_settings (project_id, settings_hash)
        VALUES (${projectId}, ${current})
        ON CONFLICT (project_id) DO UPDATE SET settings_hash = excluded.settings_hash
      `;

/**
 * A `.mcp.json` server's `env` is part of what it runs (and of the fingerprint), so the review
 * lists it under the server, `NAME=value` per line, as settings `env` entries show their values.
 */
export const withServerEnv = (server: unknown, detail: string) => {
  const env = Predicate.isObject(server) ? server.env : undefined;
  const lines = Predicate.isObject(env)
    ? Object.entries(env).map(
        ([name, value]) => `${name}=${typeof value === "string" ? value : JSON.stringify(value)}`,
      )
    : [];
  return [detail, ...lines].join("\n");
};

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
        case "unreadable":
          return `unreadable ${command.event}`;
      }
    })
    .join(", ")}.`;
