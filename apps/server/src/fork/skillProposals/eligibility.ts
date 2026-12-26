// Ported from KiroCrew@b75544f0dbef43b7340800819b36ae6cf9fbc2bd src/kiro_crew/history_consolidation_skills.py
// (`_SENSITIVE_TOOL_PATTERNS`, `_session_touched_sensitive`, `auto_min_tool_calls` default; Apache-2.0).
// Changes: TypeScript over CMDeck turn items; path checks reuse the knowledge library's secret list.
import type {
  OrchestrationV2AppThread,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";

import { isSecretPath } from "../knowledge/ignore.ts";

/** Fewer tool calls than this rarely show a procedure worth keeping (Kiro Crew's default). */
const MIN_TOOL_CALLS = 5;

export const TOOL_ITEM_TYPES = [
  "command_execution",
  "file_change",
  "dynamic_tool",
  "file_search",
  "web_search",
] as const satisfies ReadonlyArray<OrchestrationV2TurnItem["type"]>;

export type ToolItem = Extract<OrchestrationV2TurnItem, { type: (typeof TOOL_ITEM_TYPES)[number] }>;

export const isToolItem = (item: OrchestrationV2TurnItem): item is ToolItem =>
  (TOOL_ITEM_TYPES as ReadonlyArray<string>).includes(item.type);

const json = (value: unknown) => {
  try {
    return JSON.stringify(value) ?? "";
  } catch {
    return "";
  }
};

/** What a tool call aimed at: its command, file, search or input. Never its output. */
export const toolTexts = (item: ToolItem): ReadonlyArray<string> => {
  switch (item.type) {
    case "command_execution":
      return [item.input];
    case "file_change":
      return [item.fileName, ...(item.changes ?? []).map(json)];
    case "dynamic_tool":
      return [item.toolName ?? "", json(item.input)];
    case "file_search":
      return [item.pattern ?? "", ...(item.results ?? []).map((result) => result.fileName)];
    case "web_search":
      return item.patterns ?? [];
  }
};

// Cloud metadata endpoints hand out credentials without naming a file.
const METADATA_HOSTS = /\b169\.254\.169\.254\b|\bmetadata\.google\.internal\b/iu;

/**
 * Whether a text names a credential path (`~/.ssh`, `.env`, a key file, a password export) or a
 * cloud metadata endpoint. Over-matches on purpose: a skipped proposal costs nothing.
 */
export const touchesSensitivePath = (text: string): boolean => {
  if (METADATA_HOSTS.test(text)) return true;
  for (const raw of text.split(/[\s"'`=,;:()[\]{}<>|&!?*]+/u)) {
    // A sentence's full stop is not a file extension.
    const token = raw.replace(/\.+$/u, "");
    if (!/[./\\]|^id_|credentials|secret/iu.test(token)) continue;
    const relative = token.replaceAll("\\", "/").replace(/^~?\/*/u, "");
    // Checked as a folder too, so `~/.ssh` named as a whole matches the `.ssh/` rule.
    if (relative !== "" && isSecretPath(relative, true)) return true;
  }
  return false;
};

export type Ineligible = "archived" | "imported" | "private" | "few-tools" | "sensitive";

/**
 * Why a session may not produce a skill proposal, or null when it may: an archived or imported
 * thread, an incognito or temporary one, too little tool use, or any tool call that touched a
 * credential path (even one the user denied).
 */
export const ineligibility = (input: {
  readonly thread: Pick<OrchestrationV2AppThread, "archivedAt" | "historyOrigin">;
  /** Whether the thread's memory mode lets it save (not incognito or temporary). */
  readonly writes: boolean;
  readonly toolItems: ReadonlyArray<ToolItem>;
}): Ineligible | null => {
  if (input.thread.archivedAt !== null) return "archived";
  if (input.thread.historyOrigin === "v1_import") return "imported";
  if (!input.writes) return "private";
  if (input.toolItems.length < MIN_TOOL_CALLS) return "few-tools";
  if (input.toolItems.some((item) => toolTexts(item).some(touchesSensitivePath))) {
    return "sensitive";
  }
  return null;
};

/** Whether texts from a run invoked the skill: `$name` or `/name`, its folder, or a Skill tool call. */
export const usesSkill = (texts: ReadonlyArray<string>, name: string): boolean => {
  const pattern = new RegExp(
    String.raw`(?:^|[\s"'(])[$/]${name}(?![\w-])|skills[\\/]+${name}(?![\w-])|"skill"\s*:\s*"${name}"`,
    "iu",
  );
  return texts.some((text) => pattern.test(text));
};
