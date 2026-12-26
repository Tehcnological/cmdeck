// oxlint-disable effecttsgo/node-builtin-import -- Builds the fixture export zip and inspects the temp data folders the import writes.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import * as NodeZlib from "node:zlib";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { ScheduledTaskSchedule } from "@t3tools/contracts/scheduledTask";
import * as NetService from "@t3tools/shared/Net";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as HttpClient from "effect/http/HttpClient";
import * as Schema from "effect/Schema";
import * as TestConsole from "effect/testing/TestConsole";
import * as Command from "effect/cli/Command";

import { makeCli } from "../../binCli.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import * as T3Import from "../T3Import.ts";
import * as Importer from "./Importer.ts";
import { unsafeMemberName } from "./KiroCrewSource.ts";

const OPENAI_KEY = "sk-proj-KiroImportTestKey0123456789abcdef";
const GITHUB_TOKEN = `ghp_${"k1R0".repeat(9)}`;
const PREFIX = "kirocrew-export-20261128T000000Z";

const makeZip = (
  entries: ReadonlyArray<{
    readonly name: string;
    readonly data?: Buffer | string;
    readonly mode?: number;
  }>,
) => {
  const records: Array<Buffer> = [];
  const directory: Array<Buffer> = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name);
    const data = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data ?? "");
    const crc = NodeZlib.crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE((3 << 8) | 20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(((entry.mode ?? 0o100644) << 16) >>> 0, 38);
    central.writeUInt32LE(offset, 42);
    records.push(local, name, data);
    directory.push(central, name);
    offset += local.length + name.length + data.length;
  }
  const centralDirectory = Buffer.concat(directory);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralDirectory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...records, centralDirectory, end]);
};

/** Kiro's memory.db with one fact and one conversation episode. */
const memoryDb = (dir: string) => {
  const file = NodePath.join(dir, "kiro-memory.db");
  const db = new NodeSqlite.DatabaseSync(file);
  db.exec(`CREATE TABLE semantic_memory (key TEXT PRIMARY KEY, value_json TEXT NOT NULL,
    confidence REAL, source TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
    is_deleted INTEGER DEFAULT 0)`);
  db.exec(`CREATE TABLE episodic_memories (id TEXT PRIMARY KEY, text TEXT NOT NULL,
    created_at TEXT NOT NULL, is_deleted INTEGER DEFAULT 0)`);
  db.prepare("INSERT INTO semantic_memory VALUES (?, ?, 0.9, 'user', 'x', 'x', 0)").run(
    "editor",
    JSON.stringify("Helix"),
  );
  db.prepare("INSERT INTO semantic_memory VALUES (?, ?, 0.9, 'user', 'x', 'x', 1)").run(
    "forgotten",
    JSON.stringify("gone"),
  );
  db.prepare("INSERT INTO episodic_memories VALUES ('e1', 'talked', 'x', 0)").run();
  db.close();
  return NodeFS.readFileSync(file);
};

const decodeSchedule = Schema.decodeUnknownSync(Schema.fromJsonString(ScheduledTaskSchedule));

const jsonl = (rows: ReadonlyArray<unknown>) => rows.map((row) => JSON.stringify(row)).join("\n");

const exportZip = (dir: string) =>
  makeZip(
    [
      ["MANIFEST.json", JSON.stringify({ version: 3, hostname: "kiro-host", user: "kiro-user" })],
      [
        "config.json",
        JSON.stringify({
          agents: { Atlas: { member_id: "atlas" }, " Bad": {} },
          telemetry: { install_id: "install-123" },
        }),
      ],
      ["members/atlas/briefing.md", `Reviews pull requests. Token ${GITHUB_TOKEN}.`],
      [
        "workspace/memory/preferences.md",
        `# Preferences\n- Use pnpm\n- Deploy with ${GITHUB_TOKEN}\n`,
      ],
      ["workspace/memory/history/2026-11-01.md", "- summary"],
      ["memory.db", memoryDb(dir)],
      [
        "lessons.jsonl",
        [
          JSON.stringify({ ts: "x", rule: "Run tests before pushing", category: "tool" }),
          JSON.stringify({
            ts: "x",
            rule: "Use the repo script",
            category: "tool",
            repo_scope: "acme/web",
          }),
          "{not json",
        ].join("\n"),
      ],
      [
        "crons.json",
        JSON.stringify({
          version: 1,
          jobs: [
            {
              id: "j1",
              name: "Standup",
              message: "Summarize yesterday",
              schedule: { kind: "every", every_secs: 3600 },
            },
            {
              id: "j2",
              name: "Backup",
              message: "",
              command: "rsync -a ~/src /backup @everyone",
              env: { AWS_PROFILE: "x" },
              schedule: { kind: "cron", cron_expr: "0 9 * * 1" },
              timezone: "Europe/Berlin",
            },
            {
              id: "j3",
              name: "Broken",
              message: "hi",
              schedule: { kind: "cron", cron_expr: "nope" },
            },
          ],
        }),
      ],
      ["skills/review/SKILL.md", `---\nname: review\n---\nUse ${OPENAI_KEY} nowhere.`],
      ["skills/.pending/draft/SKILL.md", "unapproved"],
      [
        "mcp.json",
        JSON.stringify({
          mcpServers: { github: { command: "npx", args: ["gh-mcp"], env: { GITHUB_TOKEN } } },
        }),
      ],
      [
        "sessions/chat-1.jsonl",
        jsonl([
          { _type: "metadata", title: "Plan the release", memory_mode: "persistent" },
          { role: "user", content: `ship it with ${OPENAI_KEY}`, ts: "2026-11-01T10:00:00+01:00" },
          {
            role: "assistant",
            content: [{ type: "text", text: "Done." }],
            ts: "2026-11-01T10:01:00+01:00",
          },
          { role: "system", content: "ignored", ts: "2026-11-01T10:02:00+01:00" },
        ]),
      ],
      [
        "sessions/private.jsonl",
        jsonl([
          { _type: "metadata", title: "Secret", memory_mode: "incognito" },
          { role: "user", content: "x" },
        ]),
      ],
      ["sessions/archive/chat-1__old.jsonl", "{}"],
      [".env", `OPENAI_API_KEY=${OPENAI_KEY}`],
      ["telemetry_salt", "salt"],
      ["workflows/flow.py", "print(1)"],
      ["webhooks/tokens.json", "{}"],
    ].map(([name, data]) => ({ name: `${PREFIX}/${name}`, data: data as Buffer | string })),
  );

/** A Kiro data folder read in place, as on a machine where Kiro Crew is installed. */
const liveHome = (root: string, files: Readonly<Record<string, string>>) => {
  const home = NodePath.join(root, "kiro-home");
  NodeFS.mkdirSync(home, { recursive: true });
  for (const [name, data] of Object.entries(files)) {
    const file = NodePath.join(home, name);
    NodeFS.mkdirSync(NodePath.dirname(file), { recursive: true });
    NodeFS.writeFileSync(file, data);
  }
  return home;
};

const tempRoot = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  return yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: "t3-kiro-import-" }));
});

/** A CMDeck data folder holding one project. */
const makeTarget = (base: string, workspaceRoot: string) =>
  Effect.gen(function* () {
    const dbPath = NodePath.join(base, "userdata", "statev2.sqlite");
    yield* Effect.scoped(Layer.build(SqlitePersistence.layerFromPath(dbPath)));
    const db = new NodeSqlite.DatabaseSync(dbPath);
    db.prepare(
      `INSERT INTO projection_projects (project_id, title, has_custom_title, workspace_root,
        default_model_selection_json, auto_pull, scripts_json, tracked_folders_json, created_at, updated_at)
       VALUES ('project-1', 'Web', 0, ?, NULL, 0, '[]', '[]', '2026-11-01T00:00:00.000Z', '2026-11-01T00:00:00.000Z')`,
    ).run(workspaceRoot);
    db.close();
    return dbPath;
  });

const setup = Effect.gen(function* () {
  const root = yield* tempRoot;
  const zip = NodePath.join(root, "kiro-export.zip");
  NodeFS.writeFileSync(zip, exportZip(root));
  const target = NodePath.join(root, "cmdeck");
  const workspace = NodePath.join(root, "web");
  NodeFS.mkdirSync(workspace);
  const dbPath = yield* makeTarget(target, workspace);
  return { root, zip, target, workspace, dbPath };
});

const runCli = (args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const before = (yield* TestConsole.logLines).length;
    yield* Command.runWith(yield* makeCli({ args }), { version: "0.0.0" })(args);
    return (yield* TestConsole.logLines).slice(before).join("\n");
  });

const query = (dbPath: string, sql: string) => {
  const db = new NodeSqlite.DatabaseSync(dbPath, { readOnly: true });
  try {
    return db.prepare(sql).all();
  } finally {
    db.close();
  }
};

const allText = (dir: string): string =>
  NodeFS.readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => NodeFS.readFileSync(NodePath.join(entry.parentPath, entry.name), "latin1"))
    .join("\n");

it.layer(
  Layer.mergeAll(Importer.layer, T3Import.layer).pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        NodeServices.layer,
        NodeCrypto.layer,
        NetService.layer,
        Layer.succeed(
          HttpClient.HttpClient,
          HttpClient.make(() => Effect.die("import tests make no HTTP request")),
        ),
      ),
    ),
  ),
)("KiroCrewSource", (it) => {
  it.effect(
    "the plan lists every item with its target or why it is skipped, and writes nothing",
    () =>
      Effect.gen(function* () {
        const { zip, target, workspace, dbPath } = yield* setup;
        const before = NodeFS.statSync(dbPath).mtimeMs;
        const plan = yield* runCli([
          "import",
          "kiro",
          "--plan",
          "--source",
          zip,
          "--base-dir",
          target,
          "--project",
          workspace,
        ]);
        const line = (text: string) => plan.split("\n").find((row) => row.includes(text)) ?? "";

        assert.match(line("preferences.md: Use pnpm"), /^\s+add .*pending rule for every project/);
        // The listing is redacted before it is shortened, so no prefix of the token survives.
        assert.include(line("preferences.md: Deploy with [redacted]"), "pending rule");
        assert.notInclude(plan, "ghp_");
        assert.include(line("fact editor"), "pending fact for every project");
        assert.include(line("lesson Run tests before pushing"), "pending rule for every project");
        assert.include(
          line("lesson Use the repo script"),
          "the --project project (Kiro scoped it to acme/web)",
        );
        assert.include(line("bot Atlas"), "bot, deleted until you restore it");
        assert.include(line("bot Bad"), "cannot start or end with spaces");
        assert.include(line("schedule Standup"), "disabled scheduled task");
        assert.include(line("schedule Backup"), "flagged for review: it ran code in Kiro");
        assert.include(line("schedule Backup"), "environment and secret grants were not imported");
        assert.include(line("schedule Broken"), "cron expression");
        assert.include(line("skill review"), "copied for review");
        assert.include(line("skills/.pending/"), "unapproved skills");
        assert.include(line("MCP server github"), "left out: env GITHUB_TOKEN");
        assert.include(line("chat Plan the release"), "archived read-only chat, 2 messages");
        assert.include(line("chat Secret"), "incognito chat");
        assert.include(line("sessions/archive/"), "rotated older chat segments");
        assert.include(line("memory.db episodic memories (1)"), "not imported");
        assert.include(line("history/"), "daily summaries");
        assert.include(line(" .env "), "secret; never imported");
        assert.include(line("telemetry_salt"), "telemetry id");
        assert.include(line("workflows"), "Python code");
        assert.include(line("webhooks"), "create webhooks again");
        assert.include(line("MANIFEST.json"), "host name and user are not imported");
        assert.include(plan, "Dry run: nothing was changed.");
        assert.equal(NodeFS.statSync(dbPath).mtimeMs, before);
        assert.isFalse(NodeFS.existsSync(NodePath.join(target, "imports")));
      }).pipe(Effect.scoped),
  );

  it.effect("without --project, bots, schedules, chats and repository lessons are skipped", () =>
    Effect.gen(function* () {
      const { zip, target } = yield* setup;
      const plan = yield* (yield* (yield* Importer.Importer).source("kiro")).plan({
        source: zip,
        target,
      });
      const byName = new Map(plan.items.map((item) => [item.name, item]));
      for (const name of [
        "bot Atlas",
        "schedule Standup",
        "chat Plan the release",
        "lesson Use the repo script",
      ]) {
        assert.equal(byName.get(name)?.action, "skip", name);
        assert.include(byName.get(name)?.reason ?? "", "--project");
      }
      assert.equal(byName.get("lesson Run tests before pushing")?.action, "copy");
    }).pipe(Effect.scoped),
  );

  it.effect("imports everything inactive, without secrets, and a second run adds nothing", () =>
    Effect.gen(function* () {
      const { zip, target, workspace, dbPath } = yield* setup;
      const args = [
        "import",
        "kiro",
        "--source",
        zip,
        "--base-dir",
        target,
        "--project",
        workspace,
      ];
      const first = yield* runCli(args);
      assert.include(first, "Imported 11 items from Kiro Crew");
      assert.notInclude(first, "ghp_");

      const memory = query(
        dbPath,
        "SELECT scope, kind, provenance, status, content FROM memory_items ORDER BY content",
      );
      assert.deepEqual(
        memory.map((row) => [row.content, row.kind]),
        [
          ["Deploy with [redacted]", "rule"],
          ["Run tests before pushing", "rule"],
          ["Use pnpm", "rule"],
          ["Use the repo script", "rule"],
          ["editor: Helix", "fact"],
        ].sort(([a], [b]) => (String(a) < String(b) ? -1 : 1)),
      );
      assert.isTrue(
        memory.every((row) => row.status === "pending" && row.provenance === "imported"),
      );
      assert.deepEqual(
        memory.filter((row) => String(row.scope).startsWith("project:")).map((row) => row.content),
        ["Use the repo script"],
      );
      assert.equal(query(dbPath, "SELECT COUNT(*) AS n FROM memory_revisions")[0]?.n, 5);

      const [bot] = query(dbPath, "SELECT name, status, runtime_mode, thread_id FROM bot_profiles");
      assert.deepEqual(
        [bot?.name, bot?.status, bot?.runtime_mode],
        ["Atlas", "deleted", "approval-required"],
      );
      assert.include(
        String(query(dbPath, "SELECT instructions FROM bot_profiles")[0]?.instructions),
        "Reviews pull requests",
      );

      const tasks = query(
        dbPath,
        "SELECT title, enabled, schedule_json, prompt FROM scheduled_tasks ORDER BY title",
      );
      assert.deepEqual(
        tasks.map((task) => [task.title, task.enabled]),
        [
          ["Review: Backup", 0],
          ["Standup", 0],
        ],
      );
      assert.deepEqual(JSON.parse(String(tasks[0]?.schedule_json)), {
        type: "cron",
        expression: "0 9 * * 1",
        timeZone: "Europe/Berlin",
      });
      assert.include(String(tasks[0]?.prompt), "rsync -a ~/src /\u2060backup @\u2060everyone");
      assert.deepEqual(JSON.parse(String(tasks[1]?.schedule_json)), {
        type: "interval",
        everyMs: 3_600_000,
      });

      const threads = query(
        dbPath,
        "SELECT thread_id, title, archived_at, json_extract(payload_json, '$.historyOrigin') AS origin FROM orchestration_v2_projection_threads ORDER BY title",
      );
      assert.deepEqual(
        threads.map((row) => row.title),
        ["Atlas", "Plan the release"],
      );
      assert.isTrue(threads.every((row) => row.archived_at !== null));
      const chat = threads.find((row) => row.title === "Plan the release")!;
      assert.equal(chat.origin, "v1_import");
      assert.deepEqual(
        query(
          dbPath,
          `SELECT mode FROM thread_memory_mode WHERE thread_id = '${String(chat.thread_id)}'`,
        ),
        [{ mode: "temporary" }],
      );
      const messages = query(
        dbPath,
        `SELECT role FROM orchestration_v2_projection_messages WHERE thread_id = '${String(chat.thread_id)}' ORDER BY message_id`,
      );
      assert.deepEqual(
        messages.map((row) => row.role),
        ["user", "assistant"],
      );

      const review = NodePath.join(target, "imports", "kiro-crew");
      assert.isTrue(NodeFS.existsSync(NodePath.join(review, "skills", "review", "SKILL.md")));
      assert.isFalse(NodeFS.existsSync(NodePath.join(review, "skills", "draft")));
      assert.deepEqual(
        JSON.parse(NodeFS.readFileSync(NodePath.join(review, "mcp-servers.json"), "utf8")),
        {
          mcpServers: { github: { command: "npx", args: ["gh-mcp"], disabled: true } },
        },
      );

      // Secrets, telemetry and the export's host details reach neither the database nor the review folder.
      const stored = `${allText(NodePath.join(target, "userdata"))}\n${allText(review)}`;
      for (const secret of [
        OPENAI_KEY,
        GITHUB_TOKEN,
        "install-123",
        "kiro-host",
        "kiro-user",
        "salt\n",
      ]) {
        assert.notInclude(stored, secret, secret);
      }

      const counts = () =>
        [
          "memory_items",
          "bot_profiles",
          "scheduled_tasks",
          "orchestration_v2_projection_threads",
        ].map((table) => query(dbPath, `SELECT COUNT(*) AS n FROM ${table}`)[0]?.n);
      const before = counts();
      const second = yield* runCli(args);
      assert.include(second, "Imported 0 items from Kiro Crew");
      assert.deepEqual(counts(), before);
      const replan = yield* runCli([...args, "--plan"]);
      assert.include(replan, "To add: 0;");
    }).pipe(Effect.scoped),
  );

  it.effect("skips an interval CMDeck cannot store, so the scheduled-task list still decodes", () =>
    Effect.gen(function* () {
      const { root, target, workspace, dbPath } = yield* setup;
      const job = (name: string, everySecs: string) =>
        `{"id":"${name}","name":"${name}","message":"m","schedule":{"kind":"every","every_secs":${everySecs}}}`;
      const source = liveHome(root, {
        "crons.json": `{"jobs":[${job("Fractional", "60.0001")},${job("Huge", "1e309")},${job("Hourly", "3600")}]}`,
      });
      const kiro = yield* (yield* Importer.Importer).source("kiro");
      const result = yield* kiro.run({ source, target, project: workspace, force: false });
      const byName = new Map(result.plan.items.map((item) => [item.name, item]));
      for (const name of ["schedule Fractional", "schedule Huge"]) {
        assert.equal(byName.get(name)?.action, "skip", name);
        assert.include(byName.get(name)?.reason ?? "", "interval", name);
      }
      const rows = query(dbPath, "SELECT title, schedule_json FROM scheduled_tasks");
      assert.deepEqual(
        rows.map((row) => row.title),
        ["Hourly"],
      );
      for (const row of rows) decodeSchedule(String(row.schedule_json));
    }).pipe(Effect.scoped),
  );

  it.effect("skips a one-off run time CMDeck cannot store instead of failing the read", () =>
    Effect.gen(function* () {
      const { root, target, workspace, dbPath } = yield* setup;
      const job = (name: string, atTs: string) =>
        `{"id":"${name}","name":"${name}","message":"m","schedule":{"kind":"at","at_ts":${atTs}}}`;
      const source = liveHome(root, {
        "crons.json": `{"jobs":[${job("Past range", "1e300")},${job("Year 10000", "253402300800")},${job("Soon", "1800000000")}]}`,
      });
      const kiro = yield* (yield* Importer.Importer).source("kiro");
      const result = yield* kiro.run({ source, target, project: workspace, force: false });
      const byName = new Map(result.plan.items.map((item) => [item.name, item]));
      for (const name of ["schedule Past range", "schedule Year 10000"]) {
        assert.equal(byName.get(name)?.action, "skip", name);
        assert.include(byName.get(name)?.reason ?? "", "run time", name);
      }
      const rows = query(dbPath, "SELECT title, schedule_json FROM scheduled_tasks");
      assert.deepEqual(
        rows.map((row) => row.title),
        ["Soon"],
      );
      for (const row of rows) decodeSchedule(String(row.schedule_json));
    }).pipe(Effect.scoped),
  );

  it.effect("leaves hidden files in a skill folder behind", () =>
    Effect.gen(function* () {
      const { root, target, workspace } = yield* setup;
      const source = liveHome(root, {
        "skills/review/SKILL.md": "---\nname: review\n---\nReview carefully.",
        "skills/review/notes.md": "notes",
        "skills/review/.env": "LOCAL_TOKEN=raw-env-value-7f3a",
        "skills/review/scripts/.local_secret": "raw-local-secret-9c1d",
      });
      const kiro = yield* (yield* Importer.Importer).source("kiro");
      yield* kiro.run({ source, target, project: workspace, force: false });
      const skill = NodePath.join(target, "imports", "kiro-crew", "skills", "review");
      assert.isTrue(NodeFS.existsSync(NodePath.join(skill, "notes.md")));
      assert.isFalse(NodeFS.existsSync(NodePath.join(skill, ".env")));
      const copied = allText(skill);
      assert.notInclude(copied, "raw-env-value-7f3a");
      assert.notInclude(copied, "raw-local-secret-9c1d");
    }).pipe(Effect.scoped),
  );

  it.effect("writes a chat and its memory exclusion together", () =>
    Effect.gen(function* () {
      const { root, target, workspace, dbPath } = yield* setup;
      const source = liveHome(root, {
        "sessions/chat-1.jsonl": jsonl([
          { _type: "metadata", title: "Plan the release" },
          { role: "user", content: "ship it", ts: "2026-11-01T10:00:00Z" },
        ]),
      });
      const failModeWrite = (sql: string) => {
        const db = new NodeSqlite.DatabaseSync(dbPath);
        db.exec(sql);
        db.close();
      };
      failModeWrite(`CREATE TRIGGER fail_mode BEFORE INSERT ON thread_memory_mode
        BEGIN SELECT RAISE(ABORT, 'mode write failed'); END`);
      const kiro = yield* (yield* Importer.Importer).source("kiro");
      const input = { source, target, project: workspace, force: false };
      yield* Effect.flip(kiro.run(input));
      assert.deepEqual(
        query(
          dbPath,
          "SELECT thread_id FROM orchestration_v2_projection_threads WHERE title = 'Plan the release'",
        ),
        [],
      );

      failModeWrite("DROP TRIGGER fail_mode");
      yield* kiro.run(input);
      assert.deepEqual(
        query(
          dbPath,
          `SELECT mode FROM thread_memory_mode JOIN orchestration_v2_projection_threads USING (thread_id)
           WHERE title = 'Plan the release'`,
        ),
        [{ mode: "temporary" }],
      );
    }).pipe(Effect.scoped),
  );

  it.effect("reads a consistent snapshot of a live memory.db while Kiro holds it open", () =>
    Effect.gen(function* () {
      const { root, target } = yield* setup;
      const source = liveHome(root, {});
      // Kiro keeps memory.db open in WAL mode; the fact below is still only in the -wal file.
      const kiroDb = new NodeSqlite.DatabaseSync(NodePath.join(source, "memory.db"));
      yield* Effect.addFinalizer(() => Effect.sync(() => kiroDb.close()));
      kiroDb.exec("PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0");
      kiroDb.exec(`CREATE TABLE semantic_memory (key TEXT PRIMARY KEY, value_json TEXT NOT NULL,
        is_deleted INTEGER DEFAULT 0)`);
      kiroDb.prepare("INSERT INTO semantic_memory VALUES ('editor', ?, 0)").run('"Helix"');
      kiroDb.exec("BEGIN IMMEDIATE");
      kiroDb.prepare("INSERT INTO semantic_memory VALUES ('uncommitted', ?, 0)").run('"no"');

      const kiro = yield* (yield* Importer.Importer).source("kiro");
      const plan = yield* kiro.plan({ source, target });
      const names = plan.items.map((item) => item.name);
      assert.include(names, "fact editor");
      assert.notInclude(names, "fact uncommitted");
      assert.notInclude(names, "memory.db");
      kiroDb.exec("ROLLBACK");
    }).pipe(Effect.scoped),
  );

  it.effect("refuses an export with a path outside it, a link, or no manifest", () =>
    Effect.gen(function* () {
      const root = yield* tempRoot;
      const target = NodePath.join(root, "cmdeck");
      const kiro = yield* (yield* Importer.Importer).source("kiro");
      const refusal = (name: string, entries: Parameters<typeof makeZip>[0]) =>
        Effect.gen(function* () {
          const zip = NodePath.join(root, name);
          NodeFS.writeFileSync(zip, makeZip(entries));
          return (yield* Effect.flip(kiro.plan({ source: zip, target }))).message;
        });
      const manifest = { name: `${PREFIX}/MANIFEST.json`, data: "{}" };

      assert.include(
        yield* refusal("traversal.zip", [
          manifest,
          { name: `${PREFIX}/../../evil.txt`, data: "x" },
        ]),
        "was refused",
      );
      assert.include(
        yield* refusal("link.zip", [
          manifest,
          { name: `${PREFIX}/lessons.jsonl`, data: "/etc/passwd", mode: 0o120777 },
        ]),
        "is a link",
      );
      assert.include(
        yield* refusal("plain.zip", [{ name: "notes/lessons.jsonl", data: "{}" }]),
        "not a Kiro Crew export",
      );
      assert.isFalse(NodeFS.existsSync(NodePath.join(root, "evil.txt")));
      assert.isFalse(NodeFS.existsSync(target));

      for (const name of ["../x", "a/../../x", "/etc/x", "C:/x", "c:x", "a\\..\\x"]) {
        assert.isTrue(unsafeMemberName(name), name);
      }
      assert.isFalse(unsafeMemberName(`${PREFIX}/skills/a..b/SKILL.md`));
    }).pipe(Effect.scoped),
  );
});
