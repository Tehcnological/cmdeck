import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { AuthTerminalOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ClaudeProjectCommand } from "@t3tools/contracts/workspaceFolders";
import { msg, useGT, useMessages, type Msg } from "gt-react";
import { useState } from "react";

import { filesystemEnvironment, useFilesystemReadAccess } from "../state/filesystem";
import { useEnvironmentQuery } from "../state/query";
import { useEnvironmentScope } from "../state/session";
import { useAtomCommand } from "../state/use-atom-command";
import { trustFailureMessage } from "../fork/claudeProjectTrust.logic";
import { toastManager } from "./ui/toast";

const SOURCE_FILES: Record<ClaudeProjectCommand["source"], string> = {
  project: ".claude/settings.json",
  local: ".claude/settings.local.json",
  mcp: ".mcp.json",
  skills: ".claude/skills",
  commands: ".claude/commands",
  agents: ".claude/agents",
};

const KIND_LABELS: Record<ClaudeProjectCommand["kind"], string | Msg> = {
  hook: msg({ context: "a Claude Code hook: a command that runs on an event" })`Hook`,
  helper: msg("Helper command"),
  mcp: msg("MCP server"),
  env: msg("Environment variable"),
  unreadable: msg({
    context: "a settings file that is not valid JSON, so what it would run is unknown",
  })`Unreadable file`,
  skill: msg({ context: "a Claude Code skill: instructions and files the agent loads" })`Skill`,
  command: msg({
    context: "a Claude Code custom slash command: a prompt file the agent can run",
  })`Slash command`,
  agent: msg({
    context: "a Claude Code subagent definition: instructions and tools for a helper agent",
  })`Subagent`,
};

/** Everything a folder's Claude Code configuration would run, as the files hold it, grouped by file. */
export function ClaudeProjectCommandList({
  commands,
}: {
  commands: ReadonlyArray<ClaudeProjectCommand>;
}) {
  const m = useMessages();
  const gt = useGT();
  return (
    <div className="flex min-w-0 flex-col gap-3 text-left">
      {(["project", "local", "mcp", "skills", "commands", "agents"] as const).map((source) => {
        const declared = commands.filter((command) => command.source === source);
        if (declared.length === 0) return null;
        return (
          <div key={source} className="flex min-w-0 flex-col gap-1.5">
            <code className="text-xs text-muted-foreground">{SOURCE_FILES[source]}</code>
            {declared.map((command, index) => (
              // Entries have no identity of their own and the list is replaced as a whole.
              // oxlint-disable-next-line react/no-array-index-key
              <div key={index} className="flex min-w-0 flex-col gap-1">
                <span className="font-medium text-xs">
                  {command.event}
                  {command.matcher === undefined ? null : (
                    <span className="font-normal text-muted-foreground"> · {command.matcher}</span>
                  )}
                  <span className="font-normal text-muted-foreground">
                    {" · "}
                    {m(KIND_LABELS[command.kind])}
                  </span>
                </span>
                <pre className="max-h-40 overflow-auto whitespace-pre-wrap wrap-anywhere rounded-md border bg-muted/40 px-3 py-2 font-mono text-xs">
                  {command.detail}
                </pre>
                {command.truncated === true ? (
                  <span className="text-muted-foreground text-xs">
                    {gt({ context: "only the start of a longer text is shown" })`(truncated)`}
                  </span>
                ) : null}
              </div>
            ))}
          </div>
        );
      })}
    </div>
  );
}

/**
 * Whether a project's Claude Code settings are trusted, what its folder, or the folder of one of
 * its threads, would run, and the trust a person gives or withdraws.
 */
export function useClaudeProjectTrust(
  /** Null reads nothing. */
  target: {
    readonly environmentId: EnvironmentId;
    readonly projectId: ProjectId;
    readonly threadId?: ThreadId | undefined;
  } | null,
) {
  const gt = useGT();
  const environmentId = target?.environmentId ?? null;
  const access = useFilesystemReadAccess(environmentId);
  const canTrust = useEnvironmentScope(environmentId, AuthTerminalOperateScope);
  const query = useEnvironmentQuery(
    access.canReadFiles && target !== null
      ? filesystemEnvironment.claudeProjectTrust({
          environmentId: target.environmentId,
          input: {
            projectId: target.projectId,
            ...(target.threadId === undefined ? {} : { threadId: target.threadId }),
          },
        })
      : null,
  );
  const setTrust = useAtomCommand(filesystemEnvironment.setClaudeProjectTrust, {
    reportFailure: false,
  });
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  const save = async (trusted: boolean) => {
    if (target === null) return false;
    setSaving(true);
    setFailure(null);
    const result = await setTrust({
      environmentId: target.environmentId,
      input: {
        projectId: target.projectId,
        trusted,
        threadId: target.threadId,
        fingerprint: query.data?.fingerprint,
      },
    });
    setSaving(false);
    query.refresh();
    if (result._tag === "Failure") {
      const error = squashAtomCommandFailure(result);
      const title = trusted ? gt`Could not trust the project` : gt`Could not revoke the trust`;
      const message = trustFailureMessage(error);
      setFailure(message ?? title);
      toastManager.add({
        type: "error",
        title,
        ...(message === null ? {} : { description: message }),
      });
      return false;
    }
    return true;
  };

  return { query, canTrust, saving, save, failure, clearFailure: () => setFailure(null) };
}
