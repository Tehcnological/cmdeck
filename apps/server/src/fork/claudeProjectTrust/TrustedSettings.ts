// oxlint-disable effecttsgo/node-builtin-import -- a plain synchronous sha256 of text; no Digest service here.
import * as NodeCrypto from "node:crypto";

import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  type ClaudeProjectCommand,
  ClaudeProjectTrustError,
} from "@t3tools/contracts/workspaceFolders";
import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";
import type * as SqlClient from "effect/sql/SqlClient";

import { GATED_FOLDERS } from "./RepoSkills.ts";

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
    ? [
        {
          kind: "unreadable",
          source,
          event: file.file,
          detail: file.text.slice(0, 2000),
          ...(file.text.length > 2000 ? { truncated: true } : {}),
        },
      ]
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
 * Trust covers the complete hooks, helper commands, `env` and `.mcp.json` servers as the files
 * hold them (not the list shown, so a server's `env` or headers count) and the hash of each
 * skill, slash command and subagent. CLAUDE.md and deny and ask rules are left out, so they never
 * ask again.
 */
export const fingerprint = (
  helperKeys: ReadonlyArray<string>,
  settings: ReadonlyArray<Settings | Unreadable | undefined>,
  mcp: Settings | Unreadable | undefined,
  skills: ReadonlyMap<string, string>,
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
          // Absent without any, so trust given before they counted still holds there.
          ...(skills.size === 0 ? {} : { skills: Object.fromEntries(skills) }),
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
        case "skill":
          return `skill ${command.event}`;
        case "command":
          return `slash command ${command.event}`;
        case "agent":
          return `subagent ${command.event}`;
      }
    })
    .join(
      ", ",
    )}. Skills, slash commands and subagents in the project's other folders are left out as well.`;

// Case-insensitive: on Windows and macOS a `Settings.JSON` or `.MCP.json` linked into the
// substitute is the file Claude Code reads under its lower-case name.
const lowerCaseNotIn = (names: ReadonlyArray<string>) => (entry: string) =>
  !names.includes(entry.toLowerCase());

/**
 * The `.claude` entries an untrusted session's substitute links in: not settings, skills, slash
 * commands or subagents, nor scheduled task prompts or launch commands, which can run unasked.
 */
export const linkedIntoClaudeFolder = lowerCaseNotIn([
  "settings.json",
  "settings.local.json",
  "scheduled_tasks.json",
  "launch.json",
  ...Object.keys(GATED_FOLDERS),
]);

/** The folder entries the substitute links in: not `.claude`, `.git` or `.mcp.json`. */
export const linkedIntoRoot = lowerCaseNotIn([".claude", ".git", ".mcp.json"]);
