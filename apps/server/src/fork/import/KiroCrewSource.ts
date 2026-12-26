// oxlint-disable effecttsgo/node-builtin-import -- node:fs and node:sqlite read Kiro's files and its database copy, never in place.
// Fork-only. `cmdeck import kiro`: Kiro Crew's memory, lessons, bots, schedules, skills, MCP servers
// and chats. Everything that can reach a prompt arrives inactive until a person reviews it.
// Formats from kirodotdev/KiroCrew@b75544f0dbef43b7340800819b36ae6cf9fbc2bd (Apache-2.0); no code copied.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import * as NodeStreamPromises from "node:stream/promises";

import { EventId, ProjectId, ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import { BOT_INSTRUCTIONS_MAX_CHARS, botNameProblem } from "@t3tools/contracts/fork";
import { ModelSelection } from "@t3tools/contracts/modelSelection";
import type {
  OrchestrationV2AppThread,
  OrchestrationV2DomainEvent,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import { parseCronExpression, ScheduledTaskSchedule } from "@t3tools/contracts/scheduledTask";
import * as PlatformNodeCrypto from "@effect/platform-node/NodeCrypto";
import { normalizeProjectPathForComparison } from "@t3tools/shared/path";
import { redactSecrets } from "@t3tools/shared/redaction";
import * as DateTime from "effect/DateTime";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import type * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import type * as Yauzl from "yauzl";

import * as ServerConfig from "../../config.ts";
import * as EventSink from "../../orchestration-v2/EventSink.ts";
import * as EventStore from "../../orchestration-v2/EventStore.ts";
import * as ProjectionStore from "../../orchestration-v2/ProjectionStore.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import { messageEvents } from "../../project/AgentSessionImporter.ts";
import { MENTION } from "../../scheduledTasks/webhookTemplate.ts";
import { isServerOwnershipHeld } from "../../serverOwnership.ts";
import { openZipArchive } from "../../zipArchive.ts";
import * as T3Import from "../T3Import.ts";
import type { ImportSource } from "./Importer.ts";

// Zip-bomb caps. yauzl checks each member against its declared size, so the declared sums bound the work.
const MAX_MEMBERS = 50_000;
const MAX_MEMBER_BYTES = 512 * 1024 ** 2;
const MAX_TOTAL_BYTES = 2 * 1024 ** 3;
const MEMORY_MAX_CHARS = 4_000;
const MIN_INTERVAL_MS = 60_000;
/** Imported bots, schedules and chats ask before acting until the user chooses otherwise. */
const IMPORTED_RUNTIME_MODE: RuntimeMode = "approval-required";
const KIRO_MODEL: ModelSelection = {
  instanceId: ProviderInstanceId.make("kiro"),
  model: "default",
};
/** Where skills and MCP servers wait for review, under the CMDeck data folder. */
const REVIEW_DIR = ["imports", "kiro-crew"] as const;
const MCP_FILE = "mcp-servers.json";
const EVENT_PREFIX = "kiro-crew-import";

const SKIP_TOP_LEVEL: Readonly<Record<string, string>> = {
  ".env": "secret; never imported",
  ".local_secret": "secret; never imported",
  "sel_hmac.key": "secret; never imported",
  telemetry_salt: "telemetry id; never imported",
  vault: "secret store; never imported",
  "session_map.json": "host-local session map",
  "config.local.json": "machine-local settings, may hold credentials",
  "notification_settings.json": "Kiro notification settings",
  "ui-prefs.json": "Kiro display settings",
  workflows: "workflow definitions are Python code; port them by hand",
  webhooks: "webhook tokens cannot be reused; create webhooks again",
  "hooks.json": "webhook hooks; create them again",
  "webhook_runs.json": "webhook history",
  crons: "cron scripts are code; script jobs are imported disabled without them",
  "cron-history": "run history",
  "cron_folders.json": "Kiro schedule folders",
  "runs.json": "runtime state",
  tasks: "runtime state",
  "work-ledger": "runtime state",
  "crew-log": "runtime state",
  "memory_index.db": "search cache; rebuilt",
  memory_stores: "bot private memory; not imported",
  "memory_stores.json": "bot private memory; not imported",
  "member-records": "bot rules and goals; not imported",
  "crew-teams": "Kiro teams; not imported",
  channels: "agent channel history; not imported",
  "autonudge.json": "monitor loops are bound to Kiro chats",
  "chat_pins.json": "pins; not imported",
  apps: "Kiro apps; not imported",
  artifacts: "Kiro artifacts; not imported",
  "MANIFEST.json": "export manifest (host name and user are not imported)",
};

export class KiroImportError extends Schema.TaggedError<KiroImportError>()("KiroImportError", {
  detail: Schema.String,
}) {
  override get message(): string {
    return this.detail;
  }
}

interface MemoryRecord {
  readonly type: "memory";
  readonly id: string;
  readonly label: string;
  readonly kind: "rule" | "fact";
  readonly content: string;
  /** `global`, or the project a repository-scoped lesson goes to. */
  readonly scope: "global" | { readonly repo: string };
  readonly target: string;
}
interface BotRecord {
  readonly type: "bot";
  readonly id: string;
  readonly label: string;
  readonly name: string;
  readonly instructions: string;
}
interface TaskRecord {
  readonly type: "task";
  readonly id: string;
  readonly label: string;
  readonly title: string;
  readonly prompt: string;
  readonly schedule: ScheduledTaskSchedule;
  readonly note: string;
}
interface ThreadRecord {
  readonly type: "thread";
  readonly id: string;
  readonly label: string;
  readonly title: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly messages: ReadonlyArray<{
    readonly role: "user" | "assistant";
    readonly text: string;
    readonly createdAt: string;
  }>;
}
interface SkillRecord {
  readonly type: "skill";
  readonly id: string;
  readonly label: string;
  /** Relative to the Kiro home. */
  readonly dir: string;
}
interface McpRecord {
  readonly type: "mcp";
  readonly id: string;
  readonly label: string;
  readonly server: Readonly<Record<string, unknown>>;
  readonly dropped: ReadonlyArray<string>;
}
type KiroRecord = MemoryRecord | BotRecord | TaskRecord | ThreadRecord | SkillRecord | McpRecord;

interface Skip {
  readonly name: string;
  readonly reason: string;
}

export interface KiroRead {
  readonly records: ReadonlyArray<KiroRecord>;
  readonly skipped: ReadonlyArray<Skip>;
}

/** Plain JSON for the rows this import writes; every value is built here, so it cannot throw. */
const toJson = (value: unknown, indent?: number): string => JSON.stringify(value, null, indent);

const stableId = (kind: string, key: string) =>
  `kiro:${kind}:${NodeCrypto.createHash("sha256").update(key).digest("hex").slice(0, 32)}`;

// Redact first: a cut-off secret no longer matches its pattern, and labels are printed.
const preview = (text: string, max = 48) => {
  const line = redactSecrets(text).replace(/\s+/g, " ").trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
};

const readText = (file: string): string | undefined => {
  try {
    const stat = NodeFS.lstatSync(file);
    return stat.isFile() ? NodeFS.readFileSync(file, "utf8") : undefined;
  } catch {
    return undefined;
  }
};

const readJson = (file: string): unknown => {
  const text = readText(file);
  if (text === undefined) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const str = (value: unknown): string => (typeof value === "string" ? value.trim() : "");

/** Directory entries that are plain files or folders; links are never followed. */
const listDir = (dir: string): ReadonlyArray<NodeFS.Dirent> => {
  try {
    return NodeFS.readdirSync(dir, { withFileTypes: true }).filter(
      (entry) => entry.isFile() || entry.isDirectory(),
    );
  } catch {
    return [];
  }
};

const memoryRecord = (
  input: Omit<MemoryRecord, "type" | "content" | "target"> & { readonly content: string },
): MemoryRecord | Skip => {
  const content = redactSecrets(input.content.trim());
  if (content.length > MEMORY_MAX_CHARS) {
    return { name: input.label, reason: `longer than ${MEMORY_MAX_CHARS} characters` };
  }
  const target =
    input.scope === "global"
      ? `pending ${input.kind} for every project`
      : `pending ${input.kind} for the --project project (Kiro scoped it to ${input.scope.repo})`;
  return { type: "memory", ...input, content, target };
};

const readMemory = (root: string, scratch: string): Array<KiroRecord | Skip> => {
  const out: Array<KiroRecord | Skip> = [];
  for (const [file, kind] of [
    ["preferences.md", "rule"],
    ["projects.md", "fact"],
  ] as const) {
    const text = readText(NodePath.join(root, "workspace", "memory", file));
    if (text === undefined) continue;
    for (const line of text.split(/\r?\n/)) {
      const bullet = /^\s*[-*]\s+(.+)$/.exec(line)?.[1]?.trim();
      if (!bullet) continue;
      out.push(
        memoryRecord({
          id: stableId("memory", `${file}\n${bullet}`),
          label: `${file}: ${preview(bullet)}`,
          kind,
          content: bullet,
          scope: "global",
        }),
      );
    }
  }
  const history = NodePath.join(root, "workspace", "memory", "history");
  if (NodeFS.existsSync(history)) {
    out.push({ name: "workspace/memory/history/", reason: "daily summaries; not imported" });
  }

  // Kiro writes memory.db with WAL while it runs. VACUUM INTO from a read-only connection copies
  // one consistent snapshot; copying the db, -wal and -shm one by one can pair mismatched files.
  const source = NodePath.join(root, "memory.db");
  if (!NodeFS.existsSync(source) || !NodeFS.lstatSync(source).isFile()) return out;
  const copy = NodePath.join(scratch, "memory.db");
  let db: NodeSqlite.DatabaseSync | undefined;
  try {
    const live = new NodeSqlite.DatabaseSync(source, { readOnly: true, timeout: 5_000 });
    try {
      live.prepare("VACUUM INTO ?").run(copy);
    } finally {
      live.close();
    }
    db = new NodeSqlite.DatabaseSync(copy, { readOnly: true });
    const hasTable = (name: string) =>
      db!.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name) !==
      undefined;
    if (hasTable("semantic_memory")) {
      for (const row of db
        .prepare("SELECT key, value_json FROM semantic_memory WHERE COALESCE(is_deleted, 0) = 0")
        .all()) {
        const key = String(row.key);
        let value: unknown = row.value_json;
        try {
          value = JSON.parse(String(row.value_json));
        } catch {}
        const text = typeof value === "string" ? value : JSON.stringify(value);
        out.push(
          memoryRecord({
            id: stableId("fact", key),
            label: `fact ${preview(key, 40)}`,
            kind: "fact",
            content: `${key}: ${text}`,
            scope: "global",
          }),
        );
      }
    }
    if (hasTable("episodic_memories")) {
      const count = Number(
        db
          .prepare("SELECT COUNT(*) AS n FROM episodic_memories WHERE COALESCE(is_deleted, 0) = 0")
          .get()?.n ?? 0,
      );
      if (count > 0) {
        out.push({
          name: `memory.db episodic memories (${count})`,
          reason: "conversation episodes; not imported",
        });
      }
    }
  } catch (cause) {
    out.push({ name: "memory.db", reason: `could not be read: ${String(cause)}` });
  } finally {
    db?.close();
  }
  return out;
};

const readLessons = (root: string): Array<KiroRecord | Skip> => {
  const text = readText(NodePath.join(root, "lessons.jsonl"));
  if (text === undefined) return [];
  return text.split(/\r?\n/).flatMap((line, index): Array<KiroRecord | Skip> => {
    if (line.trim() === "") return [];
    let lesson: unknown;
    try {
      lesson = JSON.parse(line);
    } catch {
      return [{ name: `lessons.jsonl line ${index + 1}`, reason: "not valid JSON" }];
    }
    const rule = isRecord(lesson) ? str(lesson.rule) : "";
    if (!isRecord(lesson) || rule === "") {
      return [{ name: `lessons.jsonl line ${index + 1}`, reason: "no rule" }];
    }
    const negative = str(lesson.negative);
    const repo = str(lesson.repo_scope);
    return [
      memoryRecord({
        id: stableId("lesson", `${repo}\n${rule}`),
        label: `lesson ${preview(rule)}`,
        kind: "rule",
        content: negative === "" ? rule : `${rule} (Instead of: ${negative})`,
        scope: repo === "" ? "global" : { repo },
      }),
    ];
  });
};

const readBots = (root: string, config: unknown): Array<KiroRecord | Skip> => {
  const agents = isRecord(config) && isRecord(config.agents) ? config.agents : {};
  return Object.entries(agents).flatMap(([name, entry]): Array<KiroRecord | Skip> => {
    const label = `bot ${preview(name, 40)}`;
    const problem = botNameProblem(name);
    if (problem !== undefined) return [{ name: label, reason: problem }];
    const memberId = isRecord(entry) ? str(entry.member_id) : "";
    const slug = memberId !== "" ? memberId : name.toLowerCase().replace(/[^a-z0-9_-]+/g, "-");
    // A slug that is not one plain folder name cannot point outside members/.
    const briefing = /^[a-z0-9][a-z0-9_-]*$/i.test(slug)
      ? readText(NodePath.join(root, "members", slug, "briefing.md"))
      : undefined;
    const instructions = redactSecrets(
      (briefing ?? "").trim() || `Imported from the Kiro Crew agent "${name}".`,
    );
    if (instructions.length > BOT_INSTRUCTIONS_MAX_CHARS) {
      return [
        {
          name: label,
          reason: `briefing is longer than ${BOT_INSTRUCTIONS_MAX_CHARS} characters; add the bot by hand`,
        },
      ];
    }
    return [{ type: "bot", id: stableId("bot", name), label, name, instructions }];
  });
};

const isStorableSchedule = Schema.is(ScheduledTaskSchedule);

const scheduleOf = (job: Record<string, unknown>): ScheduledTaskSchedule | string => {
  const schedule = isRecord(job.schedule) ? job.schedule : {};
  const kind = str(schedule.kind);
  if (kind === "every" && typeof schedule.every_secs === "number" && schedule.every_secs > 0) {
    const everyMs = Math.max(schedule.every_secs * 1000, MIN_INTERVAL_MS);
    return Number.isSafeInteger(everyMs)
      ? { type: "interval", everyMs }
      : `interval of ${schedule.every_secs} seconds is not a whole number of milliseconds`;
  }
  if (kind === "at" && typeof schedule.at_ts === "number") {
    const once = Option.map(DateTime.make(schedule.at_ts * 1000), (at) => ({
      type: "once" as const,
      runAt: DateTime.formatIso(at),
    }));
    return Option.isSome(once) && isStorableSchedule(once.value)
      ? once.value
      : `run time ${schedule.at_ts} is not a date CMDeck can store`;
  }
  if (kind === "cron") {
    const expression = str(schedule.cron_expr);
    const parsed = parseCronExpression(expression);
    if (typeof parsed === "string") return `cron expression: ${parsed}`;
    const timeZone = str(job.timezone);
    return { type: "cron", expression, ...(timeZone === "" ? {} : { timeZone }) };
  }
  return `unknown schedule kind "${kind}"`;
};

const readCrons = (root: string): Array<KiroRecord | Skip> => {
  const store = readJson(NodePath.join(root, "crons.json"));
  const jobs = isRecord(store) && Array.isArray(store.jobs) ? store.jobs : [];
  return jobs.flatMap((job, index): Array<KiroRecord | Skip> => {
    if (!isRecord(job)) return [{ name: `crons.json job ${index + 1}`, reason: "not a job" }];
    const name = str(job.name) || str(job.id) || `job ${index + 1}`;
    const label = `schedule ${preview(name, 40)}`;
    const schedule = scheduleOf(job);
    if (typeof schedule === "string") return [{ name: label, reason: schedule }];
    // Script and command jobs ran code without a model; the task keeps the code as text to review.
    const code = str(job.command) || str(job.script);
    const message = redactSecrets(str(job.message));
    const prompt = redactSecrets(
      code === ""
        ? message
        : [
            `Review before enabling. In Kiro Crew this job ran ${str(job.command) === "" ? "the script" : "the shell command"} below directly, without a model. Enabled as is, an agent receives this text as its prompt.`,
            "",
            code.replace(MENTION, "$&⁠"),
            ...(message === "" ? [] : ["", message]),
          ].join("\n"),
    );
    if (prompt === "") return [{ name: label, reason: "no message" }];
    const dropped =
      (isRecord(job.env) && Object.keys(job.env).length > 0) ||
      (isRecord(job.secret_env) && Object.keys(job.secret_env).length > 0);
    return [
      {
        type: "task",
        id: stableId("cron", str(job.id) || name),
        label,
        title: code === "" ? name : `Review: ${name}`,
        prompt,
        schedule,
        note: [
          "disabled scheduled task",
          ...(code === "" ? [] : ["flagged for review: it ran code in Kiro"]),
          ...(dropped ? ["its environment and secret grants were not imported"] : []),
        ].join("; "),
      },
    ];
  });
};

const readSkills = (root: string): Array<KiroRecord | Skip> => {
  const out: Array<KiroRecord | Skip> = [];
  const walk = (rel: string) => {
    for (const entry of listDir(NodePath.join(root, rel))) {
      if (!entry.isDirectory()) continue;
      const child = `${rel}/${entry.name}`;
      if (entry.name.startsWith(".")) {
        out.push({
          name: `${child}/`,
          reason: entry.name === ".pending" ? "unapproved skills" : "archived or hidden",
        });
      } else if (readText(NodePath.join(root, child, "SKILL.md")) !== undefined) {
        out.push({ type: "skill", id: entry.name, label: `skill ${entry.name}`, dir: child });
      } else if (rel === "skills") {
        walk(child);
      }
    }
  };
  walk("skills");
  return out;
};

const readMcp = (root: string): Array<KiroRecord | Skip> => {
  const config = readJson(NodePath.join(root, "mcp.json"));
  const servers = isRecord(config) && isRecord(config.mcpServers) ? config.mcpServers : {};
  return Object.entries(servers).flatMap(([name, server]): Array<KiroRecord | Skip> => {
    if (!isRecord(server)) return [{ name: `MCP server ${name}`, reason: "not a definition" }];
    const kept: Record<string, unknown> = {};
    const dropped: string[] = [];
    for (const [key, value] of Object.entries(server)) {
      if (key === "command" || key === "url" || key === "type") {
        if (typeof value === "string") kept[key] = redactSecrets(value);
      } else if (key === "args" && Array.isArray(value)) {
        kept.args = value.filter((arg) => typeof arg === "string").map(redactSecrets);
      } else if ((key === "env" || key === "headers") && isRecord(value)) {
        dropped.push(...Object.keys(value).map((variable) => `${key} ${variable}`));
      }
    }
    return [
      {
        type: "mcp",
        id: name,
        label: `MCP server ${preview(name, 40)}`,
        server: { ...kept, disabled: true },
        dropped,
      },
    ];
  });
};

const messageText = (content: unknown): string => {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part) => (isRecord(part) && typeof part.text === "string" ? part.text : ""))
    .filter((text) => text !== "")
    .join("\n");
};

const isoOr = (value: unknown, fallback: string) =>
  typeof value === "string"
    ? Option.match(DateTime.make(value), { onNone: () => fallback, onSome: DateTime.formatIso })
    : fallback;

const readSessions = (root: string, importedAt: string): Array<KiroRecord | Skip> => {
  const out: Array<KiroRecord | Skip> = [];
  for (const entry of listDir(NodePath.join(root, "sessions"))) {
    const rel = `sessions/${entry.name}`;
    if (entry.isDirectory()) {
      out.push({
        name: `${rel}/`,
        reason:
          entry.name === "archive"
            ? "rotated older chat segments"
            : "search index, attachments or reply threads",
      });
      continue;
    }
    if (!entry.name.endsWith(".jsonl")) continue;
    const text = readText(NodePath.join(root, rel)) ?? "";
    const lines = text.split(/\r?\n/).filter((line) => line.trim() !== "");
    const rows = lines.flatMap((line) => {
      try {
        const row: unknown = JSON.parse(line);
        return isRecord(row) ? [row] : [];
      } catch {
        return [];
      }
    });
    const meta = rows[0]?._type === "metadata" ? rows[0] : {};
    const mode = str(meta.memory_mode);
    const label = `chat ${preview(str(meta.title) || entry.name, 40)}`;
    if (mode === "incognito" || mode === "temporary") {
      out.push({ name: label, reason: `${mode} chat; Kiro kept it out of memory` });
      continue;
    }
    // shortcut: a whole transcript goes in one write; Kiro rotates at 10 MB, so it stays bounded.
    const messages = rows.flatMap((row): ThreadRecord["messages"] => {
      const role = row.role;
      const body = redactSecrets(messageText(row.content).trim());
      return (role === "user" || role === "assistant") && body !== ""
        ? [{ role, text: body, createdAt: isoOr(row.ts, importedAt) }]
        : [];
    });
    if (messages.length === 0) {
      out.push({ name: label, reason: "no messages" });
      continue;
    }
    out.push({
      type: "thread",
      id: stableId("chat", entry.name),
      label,
      title: preview(str(meta.title), 120) || entry.name.replace(/\.jsonl$/, ""),
      createdAt: messages[0]!.createdAt,
      updatedAt: messages.at(-1)!.createdAt,
      messages,
    });
  }
  return out;
};

const CONSUMED = new Set([
  "workspace",
  "memory.db",
  "memory.db-wal",
  "memory.db-shm",
  "lessons.jsonl",
  "config.json",
  "members",
  "crons.json",
  "skills",
  "mcp.json",
  "sessions",
]);

const topLevelSkips = (names: ReadonlyArray<string>): ReadonlyArray<Skip> =>
  [...new Set(names)]
    .filter((name) => !CONSUMED.has(name))
    .sort()
    .map((name) => ({ name, reason: SKIP_TOP_LEVEL[name] ?? "not part of the import" }));

/** Reads a Kiro data home (or an extracted export) without writing to it. */
const readKiroHome = (
  root: string,
  input: {
    readonly scratch: string;
    readonly importedAt: string;
    readonly topLevel: ReadonlyArray<string>;
  },
): KiroRead => {
  const config = readJson(NodePath.join(root, "config.json"));
  const all = [
    ...readMemory(root, input.scratch),
    ...readLessons(root),
    ...readBots(root, config),
    ...readCrons(root),
    ...readSkills(root),
    ...readMcp(root),
    ...readSessions(root, input.importedAt),
  ];
  return {
    records: all.filter((item): item is KiroRecord => "type" in item),
    skipped: [
      ...all.filter((item): item is Skip => !("type" in item)),
      ...topLevelSkips(input.topLevel),
    ],
  };
};

/** True for a member name that could land outside the folder it is extracted into. */
export const unsafeMemberName = (name: string): boolean => {
  const parts = name.replace(/\\/g, "/").split("/");
  return (
    name.startsWith("/") ||
    name.startsWith("\\") ||
    /^[A-Za-z]:/.test(name) ||
    parts.includes("..") ||
    name.includes("\0")
  );
};

const isLinkEntry = (entry: Yauzl.Entry) =>
  ((entry.externalFileAttributes >>> 16) & 0o170000) === 0o120000;

/** Members the import reads; everything else stays in the archive. */
const wantedMember = (rest: ReadonlyArray<string>): boolean => {
  const [top, second, third] = rest;
  if (rest.length === 1) {
    return ["memory.db", "memory.db-wal", "memory.db-shm", "lessons.jsonl", "config.json"]
      .concat(["crons.json", "mcp.json"])
      .includes(top!);
  }
  if (top === "workspace") return second === "memory" && rest.length === 3 && third !== "history";
  if (top === "members") return rest.length === 3 && third === "briefing.md";
  if (top === "skills") return !rest.some((part) => part.startsWith("."));
  if (top === "sessions") return rest.length === 2 && second!.endsWith(".jsonl");
  return false;
};

/** A skipped folder the reader lists (unapproved skills, older chat segments): it is created
 * empty, so the plan names it, but none of its files is unpacked. */
const skippedSubfolder = (rest: ReadonlyArray<string>): ReadonlyArray<string> | undefined => {
  if (rest[0] === "sessions" && rest.length > 2) return rest.slice(0, 2);
  if (rest[0] === "workspace" && rest[2] === "history" && rest.length > 3) return rest.slice(0, 3);
  const hidden = rest[0] === "skills" ? rest.findIndex((part) => part.startsWith(".")) : -1;
  return hidden > 0 && hidden < rest.length - 1 ? rest.slice(0, hidden + 1) : undefined;
};

/** Extracts the members the import reads into `dir`; returns every top-level name in the export. */
const extractExport = Effect.fn("KiroCrewSource.extractExport")(function* (
  zipPath: string,
  dir: string,
) {
  const fail = (detail: string) =>
    new KiroImportError({ detail: `${zipPath} was refused: ${detail}` });
  const archive = yield* openZipArchive(zipPath, (detail, cause) =>
    fail(`${detail}${cause instanceof Error ? ` ${cause.message}` : ""}`),
  );
  if (archive.entryCount > MAX_MEMBERS) {
    return yield* fail(`it has more than ${MAX_MEMBERS} files.`);
  }
  const entries: Array<Yauzl.Entry> = [];
  let total = 0;
  while (true) {
    const entry = yield* archive.next;
    if (entry === null) break;
    if (unsafeMemberName(entry.fileName)) {
      return yield* fail(`the member "${entry.fileName}" points outside the archive.`);
    }
    if (isLinkEntry(entry)) return yield* fail(`the member "${entry.fileName}" is a link.`);
    if (entry.uncompressedSize > MAX_MEMBER_BYTES) {
      return yield* fail(`the member "${entry.fileName}" is too large.`);
    }
    total += entry.uncompressedSize;
    if (total > MAX_TOTAL_BYTES) return yield* fail("it unpacks to more than 2 GB.");
    entries.push(entry);
  }
  // A Kiro export holds one folder with MANIFEST.json and the data home beside it.
  const manifest = entries.filter((entry) => /^[^/]+\/MANIFEST\.json$/.test(entry.fileName));
  const prefix = manifest.length === 1 ? manifest[0]!.fileName.split("/")[0]! : undefined;
  if (prefix === undefined || entries.some((entry) => !entry.fileName.startsWith(`${prefix}/`))) {
    return yield* fail("it is not a Kiro Crew export (one folder holding MANIFEST.json).");
  }
  const topLevel: string[] = [];
  for (const entry of entries) {
    const rest = entry.fileName.slice(prefix.length + 1).split("/");
    if (rest[0] !== "" && rest[0] !== undefined) topLevel.push(rest[0]);
    const skippedFolder = skippedSubfolder(rest);
    if (skippedFolder !== undefined) {
      NodeFS.mkdirSync(NodePath.join(dir, ...skippedFolder), { recursive: true });
    }
    if (entry.fileName.endsWith("/") || !wantedMember(rest)) continue;
    const out = NodePath.join(dir, ...rest);
    if (NodePath.relative(dir, out).startsWith("..")) {
      return yield* fail(`the member "${entry.fileName}" points outside the archive.`);
    }
    yield* Effect.scoped(
      Effect.gen(function* () {
        const readable = yield* archive.streamEntry(entry);
        yield* Effect.tryPromise({
          try: async () => {
            NodeFS.mkdirSync(NodePath.dirname(out), { recursive: true });
            await NodeStreamPromises.pipeline(readable, NodeFS.createWriteStream(out));
          },
          catch: (cause) => fail(`could not unpack "${entry.fileName}": ${String(cause)}`),
        });
      }),
    );
  }
  return topLevel;
}, Effect.scoped);

/** The Kiro home to read: the folder itself, or the export unpacked into a private temp folder. */
const stage = Effect.fn("KiroCrewSource.stage")(function* (source: string) {
  const scratch = yield* Effect.acquireRelease(
    Effect.sync(() => NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "cmdeck-kiro-"))),
    (dir) =>
      Effect.sync(() => NodeFS.rmSync(dir, { recursive: true, force: true })).pipe(
        Effect.catchDefect(() => Effect.void),
      ),
  );
  if (source === "" || !NodeFS.existsSync(source)) {
    return yield* new KiroImportError({
      detail: `There is no Kiro Crew export or data folder at ${source || "(none)"}. Name it with --source.`,
    });
  }
  if (NodeFS.lstatSync(source).isFile()) {
    const root = NodePath.join(scratch, "home");
    const topLevel = yield* extractExport(source, root);
    return { root, scratch, topLevel };
  }
  return { root: source, scratch, topLevel: listDir(source).map((entry) => entry.name) };
});

interface TargetState {
  readonly existing: ReadonlySet<string>;
  readonly project: { readonly id: ProjectId; readonly model: ModelSelection } | undefined;
}

const decodeModel = Schema.decodeUnknownOption(Schema.fromJsonString(ModelSelection));

/** Which records the target already holds, and the project `--project` names. Read-only. */
const readTarget = (dbPath: string, project: string | undefined): TargetState | string => {
  if (!NodeFS.existsSync(dbPath)) {
    return project === undefined
      ? { existing: new Set(), project: undefined }
      : `CMDeck has no projects yet, so --project ${project} matches none. Start CMDeck once and add the project.`;
  }
  const db = new NodeSqlite.DatabaseSync(dbPath, { readOnly: true, timeout: 5_000 });
  try {
    const tables = new Set(
      db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
        .all()
        .map((row) => String(row.name)),
    );
    const ids = (table: string, column: string) =>
      tables.has(table)
        ? db
            .prepare(`SELECT ${column} AS id FROM ${table} WHERE ${column} LIKE 'kiro:%'`)
            .all()
            .map((row) => String(row.id))
        : [];
    const existing = new Set([
      ...ids("memory_items", "id"),
      ...ids("bot_profiles", "id"),
      ...ids("scheduled_tasks", "task_id"),
      ...ids("orchestration_v2_projection_threads", "thread_id"),
    ]);
    let found: TargetState["project"];
    if (project !== undefined) {
      const rows = tables.has("projection_projects")
        ? db
            .prepare(
              "SELECT project_id, workspace_root, default_model_selection_json FROM projection_projects WHERE deleted_at IS NULL",
            )
            .all()
        : [];
      const wanted = normalizeProjectPathForComparison(NodePath.resolve(project));
      const row = rows.find(
        (candidate) =>
          candidate.project_id === project ||
          normalizeProjectPathForComparison(String(candidate.workspace_root)) === wanted,
      );
      if (row === undefined) return `No CMDeck project has the id or folder ${project}.`;
      found = {
        id: ProjectId.make(String(row.project_id)),
        model:
          typeof row.default_model_selection_json === "string"
            ? Option.getOrElse(decodeModel(row.default_model_selection_json), () => KIRO_MODEL)
            : KIRO_MODEL,
      };
    }
    return { existing, project: found };
  } finally {
    db.close();
  }
};

const reviewDir = (target: string) => NodePath.join(target, ...REVIEW_DIR);

const existingMcpNames = (target: string): ReadonlySet<string> => {
  const current = readJson(NodePath.join(reviewDir(target), MCP_FILE));
  return new Set(
    isRecord(current) && isRecord(current.mcpServers) ? Object.keys(current.mcpServers) : [],
  );
};

const needsProject = (record: KiroRecord) =>
  record.type === "bot" ||
  record.type === "task" ||
  record.type === "thread" ||
  (record.type === "memory" && record.scope !== "global");

const targetOf = (record: KiroRecord, target: string): string => {
  switch (record.type) {
    case "memory":
      return record.target;
    case "bot":
      return "bot, deleted until you restore it";
    case "task":
      return record.note;
    case "thread":
      return `archived read-only chat, ${record.messages.length} messages, excluded from memory`;
    case "skill":
      return `copied for review to ${NodePath.join(reviewDir(target), "skills", record.id)}`;
    case "mcp":
      return `disabled, in ${NodePath.join(reviewDir(target), MCP_FILE)}${
        record.dropped.length === 0 ? "" : `; left out: ${record.dropped.join(", ")}`
      }`;
  }
};

/** Whether a record is already imported; skills and MCP servers live in the review folder. */
const alreadyImported = (record: KiroRecord, state: TargetState, target: string) => {
  if (record.type === "skill") {
    return NodeFS.existsSync(NodePath.join(reviewDir(target), "skills", record.id));
  }
  if (record.type === "mcp") return existingMcpNames(target).has(record.id);
  return state.existing.has(record.id);
};

const planOf = (
  input: { readonly source: string; readonly target: string },
  read: KiroRead,
  state: TargetState,
): { readonly plan: T3Import.ImportPlan; readonly toImport: ReadonlyArray<KiroRecord> } => {
  const toImport: KiroRecord[] = [];
  const items: T3Import.ImportItem[] = read.records.map((record) => {
    if (needsProject(record) && state.project === undefined) {
      return {
        name: record.label,
        action: "skip",
        reason: "needs a CMDeck project: name one with --project",
        bytes: 0,
      };
    }
    if (alreadyImported(record, state, input.target)) {
      return { name: record.label, action: "skip", reason: "already imported", bytes: 0 };
    }
    toImport.push(record);
    return { name: record.label, action: "copy", reason: targetOf(record, input.target), bytes: 0 };
  });
  for (const skip of read.skipped) {
    items.push({ name: skip.name, action: "skip", reason: skip.reason, bytes: 0 });
  }
  return {
    toImport,
    plan: {
      source: input.source,
      target: input.target,
      sourceSchema: undefined,
      buildSchema: 0,
      items,
      bytes: 0,
      targetHasData: false,
      merges: true,
      blockers: [],
      notes: [
        "Nothing imported is used until you review it: memory and lessons wait in Settings > Memory as pending, bots are deleted until restored, schedules are off, and skills and MCP servers wait in the review folder.",
      ],
    },
  };
};

const thread = (input: {
  readonly id: ThreadId;
  readonly projectId: ProjectId;
  readonly title: string;
  readonly model: ModelSelection;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly archivedAt: string;
  readonly historyOrigin: OrchestrationV2AppThread["historyOrigin"];
}): OrchestrationV2AppThread => {
  const createdAt = DateTime.makeUnsafe(input.createdAt);
  const updatedAt = DateTime.makeUnsafe(input.updatedAt);
  return {
    createdBy: "system",
    creationSource: "server",
    id: input.id,
    projectId: input.projectId,
    title: input.title,
    providerInstanceId: input.model.instanceId,
    modelSelection: input.model,
    runtimeMode: IMPORTED_RUNTIME_MODE,
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    linkedPullRequest: null,
    branchPullRequest: null,
    activeProviderThreadId: null,
    historyOrigin: input.historyOrigin,
    lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: input.id },
    forkedFrom: null,
    createdAt,
    updatedAt,
    archivedAt: DateTime.makeUnsafe(input.archivedAt),
    settledOverride: "settled",
    settledAt: updatedAt,
    unsettledAt: null,
    snoozedUntil: null,
    snoozedAt: null,
    pinnedAt: null,
    pinOrderKey: null,
    activeOrderKey: null,
    lastVisitedAt: null,
    deletedAt: null,
  };
};

const createdEvent = (payload: OrchestrationV2AppThread): OrchestrationV2DomainEvent => ({
  id: EventId.make(`${EVENT_PREFIX}:thread:${payload.id}:created`),
  type: "thread.created",
  threadId: payload.id,
  providerInstanceId: payload.providerInstanceId,
  occurredAt: payload.createdAt,
  payload,
});

const noticeEvent = (threadId: ThreadId, at: string): OrchestrationV2DomainEvent => {
  const when = DateTime.makeUnsafe(at);
  const id = TurnItemId.make(`${EVENT_PREFIX}:notice:${threadId}`);
  return {
    id: EventId.make(id),
    type: "turn-item.updated",
    threadId,
    occurredAt: when,
    payload: {
      id,
      threadId,
      runId: null,
      nodeId: null,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 0,
      status: "completed",
      title: null,
      startedAt: when,
      completedAt: when,
      updatedAt: when,
      type: "system_notice",
      message:
        "Imported from Kiro Crew as a read-only archive. Memory and lessons do not learn from this chat.",
    },
  };
};

/** Copies a skill folder's text files, redacted; hidden and binary files and links stay behind. */
const copySkill = (from: string, to: string): number => {
  let copied = 0;
  const staging = `${to}.partial`;
  NodeFS.rmSync(staging, { recursive: true, force: true });
  const walk = (dir: string, out: string) => {
    NodeFS.mkdirSync(out, { recursive: true });
    for (const entry of listDir(dir)) {
      // Same rule as an export: hidden names (.env, .local_secret) hold raw secrets redaction misses.
      if (entry.name.startsWith(".")) continue;
      const source = NodePath.join(dir, entry.name);
      const dest = NodePath.join(out, entry.name);
      if (entry.isDirectory()) {
        walk(source, dest);
        continue;
      }
      const bytes = NodeFS.readFileSync(source);
      if (bytes.includes(0)) continue;
      NodeFS.writeFileSync(dest, redactSecrets(bytes.toString("utf8")));
      copied += 1;
    }
  };
  walk(from, staging);
  NodeFS.renameSync(staging, to);
  return copied;
};

const writeRecords = Effect.fn("KiroCrewSource.writeRecords")(function* (input: {
  readonly root: string;
  readonly target: string;
  readonly records: ReadonlyArray<KiroRecord>;
  readonly project: TargetState["project"];
  readonly importedAt: string;
}) {
  const sql = yield* SqlClient.SqlClient;
  const sink = yield* EventSink.EventSinkV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const at = input.importedAt;
  let added = 0;
  const mcpAdded: Record<string, unknown> = {};

  for (const record of input.records) {
    if (record.type === "memory") {
      const scope = record.scope === "global" ? "global" : `project:${input.project!.id}`;
      const item = {
        id: record.id,
        scope,
        kind: record.kind,
        content: record.content,
        provenance: "imported",
        status: "pending",
        originThreadId: null,
        createdAt: at,
        updatedAt: at,
      };
      const inserted = yield* sql.withTransaction(
        Effect.gen(function* () {
          const rows = yield* sql`INSERT INTO memory_items
            (id, scope, kind, content, provenance, status, origin_thread_id, created_at, updated_at)
            VALUES (${item.id}, ${item.scope}, ${item.kind}, ${item.content}, 'imported',
              'pending', NULL, ${at}, ${at})
            ON CONFLICT (id) DO NOTHING RETURNING id`;
          if (rows.length === 0) return false;
          yield* sql`INSERT INTO memory_revisions
            (item_id, revision, actor, before_json, after_json, created_at)
            VALUES (${item.id}, 1, 'agent', NULL, ${toJson(item)}, ${at})`;
          return true;
        }),
      );
      if (inserted) added += 1;
      continue;
    }
    if (record.type === "task") {
      const rows = yield* sql`INSERT INTO scheduled_tasks (task_id, title, prompt, enabled,
          schedule_json, project_id, thread_id, thread_mode, workspace_strategy_json,
          model_selection_json, runtime_mode, interaction_mode, created_by, creation_source,
          created_at, updated_at, next_run_at, last_run_at, last_run_status, last_run_error, run_count)
        VALUES (${record.id}, ${record.title}, ${record.prompt}, 0,
          ${toJson(record.schedule)}, ${input.project!.id}, NULL, 'new_thread',
          ${toJson({ type: "root" })}, ${toJson(input.project!.model)},
          ${IMPORTED_RUNTIME_MODE}, 'default', 'user', 'server', ${at}, ${at}, NULL, NULL,
          'never', NULL, 0)
        ON CONFLICT (task_id) DO NOTHING RETURNING task_id`;
      if (rows.length > 0) added += 1;
      continue;
    }
    if (record.type === "bot") {
      const exists = yield* sql`SELECT 1 FROM bot_profiles WHERE id = ${record.id}`;
      if (exists.length > 0) continue;
      const threadId = ThreadId.make(`${record.id}:thread`);
      if ((yield* projections.findThread(threadId)) === null) {
        // A deleted bot's thread is archived; restoring the bot brings it back.
        yield* sink.write({
          events: [
            createdEvent(
              thread({
                id: threadId,
                projectId: input.project!.id,
                title: record.name,
                model: input.project!.model,
                createdAt: at,
                updatedAt: at,
                archivedAt: at,
                historyOrigin: "native",
              }),
            ),
          ],
        });
      }
      yield* sql`INSERT INTO bot_profiles (id, name, instructions, project_id, thread_id,
          model_selection_json, runtime_mode, interaction_mode, status, deleted_state_json,
          created_at, updated_at)
        VALUES (${record.id}, ${record.name}, ${record.instructions}, ${input.project!.id},
          ${threadId}, ${toJson(input.project!.model)}, ${IMPORTED_RUNTIME_MODE},
          'default', 'deleted', NULL, ${at}, ${at})
        ON CONFLICT (id) DO NOTHING`;
      added += 1;
      continue;
    }
    if (record.type === "thread") {
      const threadId = ThreadId.make(record.id);
      if ((yield* projections.findThread(threadId)) !== null) continue;
      // One transaction: a re-run skips an existing chat, so it must never exist without its mode.
      yield* sql.withTransaction(
        Effect.gen(function* () {
          yield* sink.write({
            events: [
              createdEvent(
                thread({
                  id: threadId,
                  projectId: input.project!.id,
                  title: record.title,
                  model: input.project!.model,
                  createdAt: record.createdAt,
                  updatedAt: record.updatedAt,
                  archivedAt: at,
                  historyOrigin: "v1_import",
                }),
              ),
              noticeEvent(threadId, record.createdAt),
              ...record.messages.flatMap((message, index) =>
                messageEvents({ threadId, index, message }),
              ),
            ],
          });
          // Temporary memory neither reads nor writes, so lessons and memory never learn from it.
          yield* sql`INSERT INTO thread_memory_mode (thread_id, mode, updated_at)
            VALUES (${threadId}, 'temporary', ${at}) ON CONFLICT (thread_id) DO NOTHING`;
        }),
      );
      added += 1;
      continue;
    }
    if (record.type === "skill") {
      const dest = NodePath.join(reviewDir(input.target), "skills", record.id);
      if (NodeFS.existsSync(dest)) continue;
      yield* Effect.sync(() => copySkill(NodePath.join(input.root, record.dir), dest));
      added += 1;
      continue;
    }
    mcpAdded[record.id] = record.server;
  }

  if (Object.keys(mcpAdded).length > 0) {
    const file = NodePath.join(reviewDir(input.target), MCP_FILE);
    const current = readJson(file);
    const servers = isRecord(current) && isRecord(current.mcpServers) ? current.mcpServers : {};
    const fresh = Object.fromEntries(
      Object.entries(mcpAdded).filter(([name]) => !Object.hasOwn(servers, name)),
    );
    yield* Effect.sync(() => {
      NodeFS.mkdirSync(NodePath.dirname(file), { recursive: true });
      NodeFS.writeFileSync(file, `${toJson({ mcpServers: { ...servers, ...fresh } }, 2)}\n`);
    });
    added += Object.keys(fresh).length;
  }
  return added;
});

const failed = (stage: string, path: string) => (cause: unknown) =>
  new T3Import.T3ImportFailedError({ stage, path, cause });

/** The `kiro` import source: a Kiro Crew export zip, or a Kiro data folder read in place. */
export const importSource = (
  services: Context.Context<FileSystem.FileSystem | Path.Path>,
): ImportSource => {
  const prepare = Effect.fn("KiroCrewSource.prepare")(function* (input: {
    readonly source: string;
    readonly target: string;
    readonly project?: string | undefined;
  }) {
    const importedAt = DateTime.formatIso(yield* DateTime.now);
    const staged = yield* stage(input.source).pipe(
      Effect.mapError((error) => new T3Import.T3ImportRefusedError({ reasons: [error.message] })),
    );
    const read = yield* Effect.try({
      try: () => readKiroHome(staged.root, { ...staged, importedAt }),
      catch: failed("read the Kiro Crew data", input.source),
    });
    const { dbPath } = yield* ServerConfig.deriveServerPaths(input.target, undefined);
    const state = yield* Effect.try({
      try: () => readTarget(dbPath, input.project),
      catch: failed("read the CMDeck database", dbPath),
    });
    const blockers: string[] = [];
    if (typeof state === "string") blockers.push(state);
    if (isServerOwnershipHeld(dbPath)) {
      blockers.push(
        `CMDeck is running on ${input.target}. Quit CMDeck and stop its background service, then import.`,
      );
    }
    const planned = planOf(
      input,
      read,
      typeof state === "string" ? { existing: new Set(), project: undefined } : state,
    );
    return {
      ...planned,
      plan: { ...planned.plan, blockers },
      root: staged.root,
      dbPath,
      importedAt,
      project: typeof state === "string" ? undefined : state.project,
    };
  });

  return {
    locate: (dir) => Effect.succeed(dir ?? NodePath.join(NodeOS.homedir(), ".kiro", "crew")),
    plan: (input) =>
      prepare(input).pipe(
        Effect.map((prepared) => prepared.plan),
        Effect.scoped,
        Effect.provide(services),
      ),
    run: Effect.fn("KiroCrewSource.run")(
      function* (input) {
        const prepared = yield* prepare(input);
        if (prepared.plan.blockers.length > 0) {
          return yield* new T3Import.T3ImportRefusedError({
            reasons: [...prepared.plan.blockers],
          });
        }
        const added = yield* writeRecords({
          root: prepared.root,
          target: input.target,
          records: prepared.toImport,
          project: prepared.project,
          importedAt: prepared.importedAt,
        }).pipe(
          Effect.provide(
            EventSink.layer.pipe(
              Layer.provideMerge(Layer.mergeAll(EventStore.layer, ProjectionStore.layer)),
              Layer.provideMerge(SqlitePersistence.layerFromPath(prepared.dbPath)),
              Layer.provide(PlatformNodeCrypto.layer),
            ),
          ),
          Effect.mapError(failed("write the imported records", prepared.dbPath)),
        );
        const skipped = prepared.plan.items.length - added;
        return {
          plan: prepared.plan,
          backups: [],
          removedRows: {},
          notes: [
            `Imported ${added} ${added === 1 ? "item" : "items"} from Kiro Crew; ${skipped} skipped.`,
            "Start CMDeck, then review what was imported:",
            "  - Settings > Memory: imported memory and lessons are pending until you accept them.",
            "  - Bots: imported bots are deleted until you restore them.",
            "  - Scheduled tasks: imported schedules are off; ones titled Review: ran code in Kiro.",
            "  - Archived chats: Kiro chats, read-only, excluded from memory.",
            `  - ${reviewDir(input.target)}: skills and MCP servers (disabled) to copy where you want them.`,
          ],
        };
      },
      Effect.scoped,
      Effect.provide(services),
    ),
  };
};
