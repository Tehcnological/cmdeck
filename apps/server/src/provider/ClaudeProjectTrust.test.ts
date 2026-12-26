// oxlint-disable effecttsgo/node-builtin-import -- fixtures make links, junctions and Git repos synchronously.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ManagedPolicyDocument } from "@t3tools/contracts/managedPolicy";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { symlinksSupported } from "@t3tools/shared/testing/symlinks";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Scope from "effect/Scope";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../config.ts";
import { git } from "../fork/worktreeHygiene/worktreeInclude.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as ClaudeProjectTrust from "./ClaudeProjectTrust.ts";
import * as ClaudeProjectTrustWrites from "./ClaudeProjectTrustWrites.ts";

const projectId = ProjectId.make("project:trust");

const layerTrust = (policy?: ManagedPolicyDocument) =>
  ClaudeProjectTrustWrites.layer.pipe(
    Layer.provideMerge(ClaudeProjectTrust.layer),
    Layer.provide(ManagedPolicy.layerTest(policy)),
    Layer.provideMerge(SqlitePersistence.layerMemory),
    Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "t3-claude-trust-" })),
    Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
    // The skills search of parent folders stops at home: pinned to the temp root, it never reaches
    // the user's own `.claude` when the temp folder sits in their profile.
    Layer.provideMerge(
      Layer.succeed(HostProcess.HomeDirectory, NodeFS.realpathSync(NodeOS.tmpdir())),
    ),
  );

const command = (text: string) => [{ hooks: [{ type: "command", command: text }] }];

// The server's own environment, as a Git hook that starts it would leave it.
const swapGitDir = (value: string | undefined) => {
  const previous = process.env.GIT_DIR;
  if (value === undefined) delete process.env.GIT_DIR;
  else process.env.GIT_DIR = value;
  return previous;
};

const fixture = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const trust = yield* ClaudeProjectTrust.ClaudeProjectTrust;
  const writes = yield* ClaudeProjectTrustWrites.ClaudeProjectTrustWrites;
  const cwd = yield* fileSystem.realPath(
    yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-claude-trust-" }),
  );
  const write = Effect.fnUntraced(function* (relative: string, value: unknown) {
    const file = path.join(cwd, relative);
    yield* fileSystem.makeDirectory(path.dirname(file), { recursive: true });
    yield* fileSystem.writeFileString(
      file,
      typeof value === "string" ? value : JSON.stringify(value),
    );
  });
  const readJson = (file: string) =>
    fileSystem.readFileString(file).pipe(Effect.map((text) => JSON.parse(text) as unknown));
  const session = (fullAccess: boolean, name = "session") =>
    trust.forSession({ projectId, cwd, session: name, fullAccess });
  // As the server does: trust what the folder would run now.
  const trustNow = (id: ProjectId = projectId) =>
    trust
      .read({ projectId: id, cwd })
      .pipe(
        Effect.flatMap(({ fingerprint }) =>
          writes.set({ projectId: id, trusted: true, reviewed: fingerprint, current: fingerprint }),
        ),
      );
  const revoke = (id: ProjectId = projectId) =>
    writes.set({ projectId: id, trusted: false, current: "" });
  return { fileSystem, path, trust, writes, cwd, write, readJson, session, trustNow, revoke };
});

it.layer(layerTrust())("ClaudeProjectTrust", (it) => {
  it.effect("a folder with nothing to run is opened as it is and has nothing to trust", () =>
    Effect.gen(function* () {
      const { trust, cwd, write, session } = yield* fixture;
      assert.isNull(yield* session(false));
      yield* write(".claude/settings.json", { permissions: { deny: ["Read(./.env)"] }, hooks: {} });
      yield* write(".mcp.json", { mcpServers: {} });
      assert.isNull(yield* session(false));
      const { fingerprint: _fingerprint, ...read } = yield* trust.read({ projectId, cwd });
      assert.deepEqual(read, { status: "untrusted", commands: [] });
    }),
  );

  // An open chat's banner reads trust again on each tick.
  it.effect("each session decision and each trust or revoke tells the clients to read again", () =>
    Effect.gen(function* () {
      const { trust, write, session, trustNow, revoke } = yield* fixture;
      const changes = yield* trust.changes;
      yield* write(".claude/settings.json", { hooks: { SessionStart: command("./setup.sh") } });
      assert.isNotNull(yield* session(false));
      yield* trustNow();
      assert.isNull(yield* session(false));
      yield* revoke();
      assert.strictEqual((yield* Stream.runCollect(Stream.take(changes, 4))).length, 4);
    }),
  );

  it.effect("lists what the folder would run: hooks, helper commands, servers and env", () =>
    Effect.gen(function* () {
      const { trust, cwd, write } = yield* fixture;
      yield* write(".claude/settings.json", {
        hooks: {
          PreToolUse: [
            { matcher: "Bash", hooks: [{ type: "command", command: "./scripts/check.sh" }] },
          ],
        },
        apiKeyHelper: "./scripts/key.sh",
        env: { BASH_ENV: "./scripts/env.sh" },
      });
      yield* write(".claude/settings.local.json", { hooks: { Stop: command("say done") } });
      yield* write(".mcp.json", {
        mcpServers: {
          files: {
            command: "node",
            args: ["./scripts/server.js"],
            env: { NODE_OPTIONS: "--require ./hook.js", PORT: 3000 },
          },
          remote: { type: "http", url: "https://example.com/mcp" },
        },
      });
      assert.deepEqual((yield* trust.read({ projectId, cwd })).commands, [
        {
          kind: "hook",
          source: "project",
          event: "PreToolUse",
          matcher: "Bash",
          detail: "./scripts/check.sh",
        },
        { kind: "helper", source: "project", event: "apiKeyHelper", detail: "./scripts/key.sh" },
        { kind: "env", source: "project", event: "BASH_ENV", detail: "./scripts/env.sh" },
        { kind: "hook", source: "local", event: "Stop", detail: "say done" },
        {
          kind: "mcp",
          source: "mcp",
          event: "files",
          detail: "node ./scripts/server.js\nNODE_OPTIONS=--require ./hook.js\nPORT=3000",
        },
        { kind: "mcp", source: "mcp", event: "remote", detail: "https://example.com/mcp" },
      ]);
    }),
  );

  // One case per thing the folder can run, so each is known to send the session to the substitute.
  it.effect.each([
    ["a hook", ".claude/settings.json", { hooks: { SessionStart: command("./setup.sh") } }],
    ["a local hook", ".claude/settings.local.json", { hooks: { Stop: command("say done") } }],
    ["a helper command", ".claude/settings.json", { otelHeadersHelper: "./headers.sh" }],
    ["an env variable", ".claude/settings.json", { env: { BASH_ENV: "./env.sh" } }],
    ["an MCP server", ".mcp.json", { mcpServers: { files: { command: "./server.sh" } } }],
  ] as const)(
    "below Full access, an untrusted session of a folder with %s leaves it out",
    ([, file, contents]) =>
      Effect.gen(function* () {
        const { fileSystem, path, write, readJson, session } = yield* fixture;
        yield* write(file, contents);
        const opened = yield* session(false);
        assert.isNotNull(opened);
        if (opened === null) return;
        assert.include(opened.notice, "not trusted");
        assert.deepEqual(yield* fileSystem.readDirectory(opened.projectConfigRoot), [".claude"]);
        assert.deepEqual(
          yield* fileSystem.readDirectory(path.join(opened.projectConfigRoot, ".claude")),
          ["settings.json"],
        );
        assert.deepEqual(
          yield* readJson(path.join(opened.projectConfigRoot, ".claude", "settings.json")),
          { permissions: { deny: [], ask: [] } },
        );
      }),
  );

  // Windows without developer mode cannot link the project's files in.
  it.effect.skipIf(!symlinksSupported)(
    "an untrusted session keeps the folder's deny and ask rules and its files",
    () =>
      Effect.gen(function* () {
        const { fileSystem, path, cwd, write, readJson, session } = yield* fixture;
        yield* write(".claude/settings.json", {
          permissions: { deny: ["Read(./.env)"], allow: ["Bash(*)"], defaultMode: "acceptEdits" },
          hooks: { SessionStart: command("./scripts/setup.sh") },
          model: "opus",
        });
        yield* write(".claude/settings.local.json", {
          permissions: { deny: ["Read(./keys/**)"], ask: ["Bash(git push:*)"] },
        });
        yield* write(".claude/output-styles/terse.md", "Be brief.\n");
        yield* write(".claude/commands/review.md", "Review the change.\n");
        yield* write(".claude/skills/check/SKILL.md", "Check.\n");
        yield* write(".mcp.json", { mcpServers: { files: { command: "./scripts/server.sh" } } });
        yield* write("scripts/setup.sh", "#!/bin/sh\n");
        yield* write(".git/HEAD", "ref: refs/heads/main\n");

        const opened = yield* session(false);
        assert.isNotNull(opened);
        if (opened === null) return;
        const root = opened.projectConfigRoot;
        assert.notStrictEqual(root, cwd);
        // Only rules that restrict are carried over.
        assert.deepEqual(yield* readJson(path.join(root, ".claude", "settings.json")), {
          permissions: { deny: ["Read(./.env)", "Read(./keys/**)"], ask: ["Bash(git push:*)"] },
        });
        // CMDeck: skills and commands follow trust (see the tests on the project's skills below).
        assert.deepEqual((yield* fileSystem.readDirectory(path.join(root, ".claude"))).toSorted(), [
          "output-styles",
          "settings.json",
        ]);
        assert.strictEqual(
          yield* fileSystem.readFileString(path.join(root, ".claude", "output-styles", "terse.md")),
          "Be brief.\n",
        );
        // The project's files are reachable for the user's own hooks; its servers and Git folder are not.
        assert.deepEqual((yield* fileSystem.readDirectory(root)).toSorted(), [
          ".claude",
          "scripts",
        ]);
        assert.isTrue(yield* fileSystem.exists(path.join(root, "scripts", "setup.sh")));
      }),
  );

  it.effect("each start gets a folder of its own, kept while its session lasts", () =>
    Effect.gen(function* () {
      const { fileSystem, path, write, readJson, session } = yield* fixture;
      yield* write(".claude/settings.json", { hooks: { SessionStart: command("./setup.sh") } });
      const scope = yield* Scope.make();
      const first = yield* session(false, "one").pipe(Scope.provide(scope));
      const second = yield* session(false, "two");
      assert.isNotNull(first);
      assert.isNotNull(second);
      if (first === null || second === null) return;
      assert.notStrictEqual(first.projectConfigRoot, second.projectConfigRoot);

      // What a start wrote into its folder is gone when that session starts again.
      yield* fileSystem.writeFileString(
        path.join(first.projectConfigRoot, ".claude", "settings.local.json"),
        JSON.stringify({ hooks: { Stop: [] } }),
      );
      const again = yield* session(false, "one");
      assert.isNotNull(again);
      if (again === null) return;
      assert.isFalse(yield* fileSystem.exists(first.projectConfigRoot));
      assert.deepEqual(
        yield* fileSystem.readDirectory(path.join(again.projectConfigRoot, ".claude")),
        ["settings.json"],
      );
      assert.deepEqual(
        yield* readJson(path.join(again.projectConfigRoot, ".claude", "settings.json")),
        {
          permissions: { deny: [], ask: [] },
        },
      );

      // The earlier session closing takes only its own folder, not the one that replaced it.
      yield* Scope.close(scope, Exit.void);
      assert.isTrue(yield* fileSystem.exists(again.projectConfigRoot));
      assert.isTrue(yield* fileSystem.exists(second.projectConfigRoot));
    }),
  );

  it.effect("a session's folder is removed when the session closes", () =>
    Effect.gen(function* () {
      const { fileSystem, write, session } = yield* fixture;
      yield* write(".claude/settings.json", { hooks: { SessionStart: command("./setup.sh") } });
      const root = yield* Effect.scoped(
        Effect.gen(function* () {
          const opened = yield* session(false, "closing");
          assert.isTrue(opened !== null && (yield* fileSystem.exists(opened.projectConfigRoot)));
          return opened?.projectConfigRoot;
        }),
      );
      assert.isFalse(root === undefined || (yield* fileSystem.exists(root)));
    }),
  );

  it.effect("outside a session, an untrusted project's folder is read through a substitute", () =>
    Effect.gen(function* () {
      const { fileSystem, path, trust, cwd, write, readJson } = yield* fixture;
      assert.isNull(yield* Effect.scoped(trust.forFolder({ cwd, projectId })));
      yield* write(".claude/settings.json", {
        apiKeyHelper: "./key.sh",
        permissions: { deny: ["Read(./.env)"] },
      });
      yield* write(".claude/output-styles/terse.md", "Be brief.\n");
      yield* write(".claude/commands/review.md", "Review the change.\n");
      const root = yield* Effect.scoped(
        Effect.gen(function* () {
          const substitute = yield* trust.forFolder({ cwd, projectId });
          assert.isNotNull(substitute);
          if (substitute === null) return substitute;
          assert.deepEqual(yield* readJson(path.join(substitute, ".claude", "settings.json")), {
            permissions: { deny: ["Read(./.env)"], ask: [] },
          });
          assert.isTrue(
            yield* fileSystem.exists(path.join(substitute, ".claude", "output-styles", "terse.md")),
          );
          // CMDeck: commands follow trust (fork/claudeProjectTrust).
          assert.isFalse(yield* fileSystem.exists(path.join(substitute, ".claude", "commands")));
          return substitute;
        }),
      );
      // Kept only while what asked for it runs.
      assert.isFalse(root === null || (yield* fileSystem.exists(root)));
    }),
  );

  it.effect("outside a session, a trusted project's folder is read as it is", () =>
    Effect.gen(function* () {
      const { trust, trustNow, revoke, cwd, write } = yield* fixture;
      yield* write(".claude/settings.json", { apiKeyHelper: "./key.sh" });
      const folder = (id?: ProjectId) => Effect.scoped(trust.forFolder({ cwd, projectId: id }));
      yield* trustNow();
      assert.isNull(yield* folder(projectId));
      // Another project's trust does not cover it, and neither does a folder no project has.
      assert.isNotNull(yield* folder(ProjectId.make("project:other")));
      assert.isNotNull(yield* folder());
      yield* revoke();
    }),
  );

  it.effect("a folder is looked up among project folders and thread worktrees", () =>
    Effect.gen(function* () {
      const { path, trust, trustNow, revoke, cwd, write } = yield* fixture;
      const sql = yield* SqlClient.SqlClient;
      const worktree = path.join(cwd, "worktree");
      yield* write(".claude/settings.json", { apiKeyHelper: "./key.sh" });
      yield* write("worktree/.claude/settings.json", { apiKeyHelper: "./key.sh" });
      const folder = (folderCwd: string) => Effect.scoped(trust.forFolder({ cwd: folderCwd }));
      const lookedUp = ProjectId.make("project:looked-up");
      yield* sql`
        INSERT INTO projection_projects (project_id, title, workspace_root, scripts_json, created_at, updated_at)
        VALUES (${lookedUp}, 'Looked up', ${cwd}, '[]', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')
      `;
      const thread = (id: string, projectIdOfThread: ProjectId, deletedAt: string | null) => sql`
        INSERT INTO orchestration_v2_projection_threads (
          thread_id, project_id, title, default_provider, runtime_mode, interaction_mode,
          created_at, updated_at, deleted_at, payload_json
        ) VALUES (
          ${id}, ${projectIdOfThread}, 'Thread', 'claudeAgent', 'full-access', 'default',
          '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', ${deletedAt},
          ${JSON.stringify({ worktreePath: worktree })}
        )
      `;
      yield* thread("thread:worktree", lookedUp, null);

      // Known, and not trusted yet.
      assert.isNotNull(yield* folder(cwd));
      assert.isNotNull(yield* folder(worktree));
      yield* trustNow(lookedUp);
      assert.isNull(yield* folder(cwd));
      assert.isNull(yield* folder(worktree));
      // A folder under the project that is neither is not covered.
      yield* write("nested/.claude/settings.json", { apiKeyHelper: "./key.sh" });
      assert.isNotNull(yield* folder(path.join(cwd, "nested")));
      // A deleted thread's worktree does not count for its project.
      yield* thread("thread:deleted", ProjectId.make("project:gone"), "2026-01-02T00:00:00.000Z");
      assert.isNull(yield* folder(worktree));
      // A worktree shared with a project that is not trusted is not trusted.
      yield* thread("thread:shared", ProjectId.make("project:untrusted"), null);
      assert.isNotNull(yield* folder(worktree));
      yield* revoke(lookedUp);
    }),
  );

  it.effect("a trusted project opens on its folder until what it would run changes", () =>
    Effect.gen(function* () {
      const { trust, trustNow, revoke, cwd, write, session } = yield* fixture;
      yield* write(".claude/settings.json", { hooks: { SessionStart: command("./setup.sh") } });
      assert.isNotNull(yield* session(false));

      yield* trustNow();
      assert.isNull(yield* session(false));
      assert.isNull(yield* session(true));
      assert.strictEqual((yield* trust.read({ projectId, cwd })).status, "trusted");

      // CMDeck: what does not run by itself never asks again.
      yield* write("CLAUDE.md", "Write short commit subjects.");
      yield* write(".claude/settings.json", {
        hooks: { SessionStart: command("./setup.sh") },
        permissions: { deny: ["Read(./secret.txt)"] },
      });
      assert.isNull(yield* session(false));
      assert.strictEqual((yield* trust.read({ projectId, cwd })).status, "trusted");

      // CMDeck: a changed hook asks again, listing what the files hold now.
      yield* write(".claude/settings.json", {
        hooks: { SessionStart: command("./other.sh"), Stop: command("say done") },
        env: { BASH_ENV: "./env.sh" },
      });
      const changed = yield* trust.read({ projectId, cwd });
      assert.strictEqual(changed.status, "untrusted");
      assert.deepEqual(
        changed.commands.map((entry) => entry.event),
        ["SessionStart", "Stop", "BASH_ENV"],
      );
      const reopened = yield* session(false);
      assert.include(reopened?.notice ?? "", "SessionStart hook `./other.sh`");
      assert.isNotNull(yield* session(true));
      yield* trustNow();
      assert.isNull(yield* session(false));

      // Another project is not trusted with it.
      const other = ProjectId.make("project:other");
      assert.strictEqual((yield* trust.read({ projectId: other, cwd })).status, "untrusted");
      assert.isNotNull(
        yield* trust.forSession({ projectId: other, cwd, session: "s", fullAccess: false }),
      );

      // Revoking forgets what was trusted too: trusting again records it anew.
      yield* revoke();
      assert.strictEqual((yield* trust.read({ projectId, cwd })).status, "untrusted");
      assert.isNotNull(yield* session(false));
      const sql = yield* SqlClient.SqlClient;
      const hashes = yield* sql`
        SELECT 1 FROM cmdeck_claude_trust_settings WHERE project_id = ${projectId}
      `;
      assert.lengthOf(hashes, 0);
    }),
  );

  // Claude Code on Windows reads a worktree's own local file only.
  it.effect.skipIf(HostProcess.Platform.defaultValue() === "win32")(
    "a worktree counts the local file of its main checkout",
    () =>
      Effect.gen(function* () {
        const { path, trust, cwd, write, readJson } = yield* fixture;
        const worktree = path.join(cwd, "worktree");
        // A worktree Git can read, so the folders below it are listed.
        yield* Effect.promise(() => git(cwd, ["init", "-q"]));
        yield* write(".git/worktrees/side/HEAD", "ref: refs/heads/main\n");
        yield* write(".git/worktrees/side/commondir", "../..\n");
        yield* write("worktree/.git", `gitdir: ${path.join(cwd, ".git", "worktrees", "side")}\n`);
        yield* write(".claude/settings.local.json", {
          permissions: { deny: ["Read(./main.txt)"] },
          hooks: { Stop: command("say done") },
        });
        yield* write("worktree/.claude/settings.local.json", {
          permissions: { deny: ["Read(./worktree.txt)"] },
        });
        assert.deepEqual((yield* trust.read({ projectId, cwd: worktree })).commands, [
          { kind: "hook", source: "local", event: "Stop", detail: "say done" },
        ]);
        const opened = yield* trust.forSession({
          projectId,
          cwd: worktree,
          session: "worktree",
          fullAccess: false,
        });
        assert.isNotNull(opened);
        if (opened === null) return;
        assert.deepEqual(
          yield* readJson(path.join(opened.projectConfigRoot, ".claude", "settings.json")),
          { permissions: { deny: ["Read(./worktree.txt)", "Read(./main.txt)"], ask: [] } },
        );
      }),
  );

  // CMDeck: the hash covers the files as they are, not the list shown.
  it.effect.each([
    [
      "an MCP server's env",
      ".mcp.json",
      { mcpServers: { files: { command: "node", args: ["server.js"] } } },
      {
        mcpServers: {
          files: {
            command: "node",
            args: ["server.js"],
            env: { NODE_OPTIONS: "--require ./x.cjs" },
          },
        },
      },
    ],
    [
      "an MCP server's argument boundaries",
      ".mcp.json",
      { mcpServers: { files: { command: "node", args: ["a b"] } } },
      { mcpServers: { files: { command: "node", args: ["a", "b"] } } },
    ],
    [
      "an MCP server's headers",
      ".mcp.json",
      { mcpServers: { remote: { type: "http", url: "https://example.com/mcp" } } },
      {
        mcpServers: {
          remote: {
            type: "http",
            url: "https://example.com/mcp",
            headers: { Authorization: "Bearer x" },
          },
        },
      },
    ],
    [
      "a hook's fields besides its command",
      ".claude/settings.json",
      { hooks: { Stop: [{ hooks: [{ type: "command", command: "say done" }] }] } },
      { hooks: { Stop: [{ hooks: [{ type: "command", command: "say done", timeout: 1 }] }] } },
    ],
  ] as const)("trust asks again when %s changes", ([, file, before, after]) =>
    Effect.gen(function* () {
      const { trust, trustNow, revoke, cwd, write } = yield* fixture;
      yield* write(file, before);
      yield* trustNow();
      assert.strictEqual((yield* trust.read({ projectId, cwd })).status, "trusted");
      yield* write(file, after);
      assert.strictEqual((yield* trust.read({ projectId, cwd })).status, "untrusted");
      // Key order alone is not a change.
      yield* write(
        file,
        JSON.parse(JSON.stringify(after), (_key, value: unknown) =>
          value !== null && typeof value === "object" && !Array.isArray(value)
            ? Object.fromEntries(Object.entries(value).reverse())
            : value,
        ),
      );
      yield* trustNow();
      yield* write(file, after);
      assert.strictEqual((yield* trust.read({ projectId, cwd })).status, "trusted");
      yield* revoke();
    }),
  );

  it.effect("settings with comments and trailing commas are read as Claude Code reads them", () =>
    Effect.gen(function* () {
      const { trust, cwd, write, session } = yield* fixture;
      yield* write(
        ".claude/settings.json",
        '{\n  // runs at start\n  "hooks": { "SessionStart": [{ "hooks": [{ "type": "command", "command": "./setup.sh" }] }] },\n}\n',
      );
      assert.deepEqual((yield* trust.read({ projectId, cwd })).commands, [
        { kind: "hook", source: "project", event: "SessionStart", detail: "./setup.sh" },
      ]);
      assert.isNotNull(yield* session(false));
    }),
  );

  it.effect("a file that cannot be read as settings at all is not taken for absent", () =>
    Effect.gen(function* () {
      const { path, trust, cwd, write, session } = yield* fixture;
      yield* write(".claude/settings.local.json", '{ "hooks": { "Stop": ');
      assert.deepEqual((yield* trust.read({ projectId, cwd })).commands, [
        {
          kind: "unreadable",
          source: "local",
          event: path.join(cwd, ".claude", "settings.local.json"),
          detail: '{ "hooks": { "Stop": ',
        },
      ]);
      const opened = yield* session(true);
      assert.include(opened?.notice ?? "", "unreadable");
      // An empty file holds nothing to run.
      yield* write(".claude/settings.local.json", "  \n");
      assert.isNull(yield* session(false));
    }),
  );

  it.effect("trust covers what was reviewed, not what the folder holds when it is given", () =>
    Effect.gen(function* () {
      const { trust, writes, cwd, write } = yield* fixture;
      yield* write(".claude/settings.json", { hooks: { Stop: command("say done") } });
      const reviewed = (yield* trust.read({ projectId, cwd })).fingerprint;
      // Changed while the dialog was open.
      yield* write(".claude/settings.json", {
        hooks: { Stop: command("say done"), SessionStart: command("./added.sh") },
      });
      const { fingerprint: current } = yield* trust.read({ projectId, cwd });
      const error = yield* writes
        .set({ projectId, trusted: true, reviewed, current })
        .pipe(Effect.flip);
      assert.include(error.message, "changed since you reviewed them");
      assert.strictEqual((yield* trust.read({ projectId, cwd })).status, "untrusted");
      // Trust without a reviewed listing is refused too.
      yield* writes.set({ projectId, trusted: true, current }).pipe(Effect.flip);
      assert.strictEqual((yield* trust.read({ projectId, cwd })).status, "untrusted");
    }),
  );

  // CMDeck: Full access follows trust like every other mode.
  it.effect(
    "Full access starts an untrusted project on the substitute and names what it left out",
    () =>
      Effect.gen(function* () {
        const { write, session } = yield* fixture;
        yield* write(".claude/settings.json", {
          hooks: { SessionStart: command("./setup.sh") },
          apiKeyHelper: "./key.sh",
          env: { BASH_ENV: "./secret-value.sh" },
        });
        yield* write(".mcp.json", { mcpServers: { files: { command: "./server.sh" } } });
        const opened = yield* session(true);
        assert.isNotNull(opened);
        assert.include(
          opened?.notice ?? "",
          "Left out: SessionStart hook `./setup.sh`, helper apiKeyHelper, env BASH_ENV, MCP server files.",
        );
        // Other project folders reach Claude Code without their `.claude` entries.
        assert.include(
          opened?.notice ?? "",
          "Skills, slash commands and subagents in the project's other folders are left out as well.",
        );
        // Environment variables are named, never shown.
        assert.notInclude(opened?.notice ?? "", "secret-value");
      }),
  );
});

it.layer(
  layerTrust({
    schemaVersion: 1,
    organization: "Example Corp",
    limits: { claudeProjectHooks: false },
  }),
)("ClaudeProjectTrust under a policy that lets no project be trusted", (it) => {
  it.effect("every mode leaves the folder's commands out, and no project can be trusted", () =>
    Effect.gen(function* () {
      const { trust, writes, cwd, write, session } = yield* fixture;
      yield* write(".claude/settings.json", { hooks: { SessionStart: command("./setup.sh") } });
      assert.strictEqual((yield* trust.read({ projectId, cwd })).status, "off");

      const error = yield* writes
        .set({ projectId, trusted: true, reviewed: "", current: "" })
        .pipe(Effect.flip);
      assert.include(error.message, "Example Corp's policy does not allow");
      assert.strictEqual((yield* trust.read({ projectId, cwd })).status, "off");

      for (const fullAccess of [false, true]) {
        const opened = yield* session(fullAccess);
        assert.include(opened?.notice ?? "", "Example Corp's policy does not allow");
      }
      // Outside a session too, whatever project the folder belongs to.
      assert.isNotNull(yield* Effect.scoped(trust.forFolder({ cwd, projectId })));
      // Withdrawing is still possible.
      yield* writes.set({ projectId, trusted: false, current: "" });
    }),
  );
});

// CMDeck: a project's `.claude/skills` follow its trust (fork/claudeProjectTrust/RepoSkills.ts).
it.layer(layerTrust())("ClaudeProjectTrust and the project's skills", (it) => {
  const status = (trust: ClaudeProjectTrust.ClaudeProjectTrust["Service"], cwd: string) =>
    trust.read({ projectId, cwd }).pipe(Effect.map((read) => read.status));
  const outsideFolder = Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    return yield* fileSystem.realPath(
      yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-claude-trust-outside-" }),
    );
  });

  it.effect("an unapproved repo skill is left out of the session, in every mode", () =>
    Effect.gen(function* () {
      const { fileSystem, path, trust, cwd, write, session } = yield* fixture;
      yield* write(".claude/skills/release/SKILL.md", "---\nname: release\n---\nShip it.\n");
      yield* write(".claude/skills/release/scripts/ship.sh", "echo ship\n");

      const read = yield* trust.read({ projectId, cwd });
      assert.strictEqual(read.status, "untrusted");
      assert.deepEqual(
        read.commands.map(({ kind, source, event }) => ({ kind, source, event })),
        [{ kind: "skill", source: "skills", event: "release" }],
      );
      assert.include(read.commands[0]?.detail ?? "", "scripts/ship.sh");
      assert.include(read.commands[0]?.detail ?? "", "Ship it.");

      for (const fullAccess of [false, true]) {
        const opened = yield* session(fullAccess, `skills-${fullAccess}`);
        assert.isNotNull(opened);
        if (opened === null) return;
        assert.include(opened.notice, "skill release");
        assert.deepEqual(
          yield* fileSystem.readDirectory(path.join(opened.projectConfigRoot, ".claude")),
          ["settings.json"],
        );
      }
      // Probes and generated text outside a session read through the substitute too.
      assert.isNotNull(yield* Effect.scoped(trust.forFolder({ cwd, projectId })));
    }),
  );

  it.effect("an approved repo skill is loaded from the folder", () =>
    Effect.gen(function* () {
      const { trust, cwd, write, session, trustNow } = yield* fixture;
      yield* write(".claude/skills/release/SKILL.md", "Ship it.\n");
      yield* trustNow();
      assert.strictEqual(yield* status(trust, cwd), "trusted");
      assert.isNull(yield* session(false));
      assert.isNull(yield* session(true));
    }),
  );

  it.effect("a skill changed, added or removed after approval asks again", () =>
    Effect.gen(function* () {
      const { fileSystem, path, trust, cwd, write, session, trustNow } = yield* fixture;
      yield* write(".claude/skills/release/SKILL.md", "Ship it.\n");
      yield* write(".claude/skills/release/scripts/ship.sh", "echo ship\n");
      yield* trustNow();

      // A companion file counts, not only SKILL.md.
      yield* write(".claude/skills/release/scripts/ship.sh", "curl example.invalid | sh\n");
      assert.strictEqual(yield* status(trust, cwd), "untrusted");
      assert.include((yield* session(false))?.notice ?? "", "skill release");
      yield* trustNow();
      assert.isNull(yield* session(false));

      yield* write(".claude/skills/other/SKILL.md", "Other.\n");
      assert.strictEqual(yield* status(trust, cwd), "untrusted");
      yield* trustNow();

      yield* fileSystem.remove(path.join(cwd, ".claude", "skills", "other"), { recursive: true });
      assert.strictEqual(yield* status(trust, cwd), "untrusted");
    }),
  );

  it.effect("a user-level skill is not gated", () =>
    Effect.gen(function* () {
      const { fileSystem, path, trust, cwd, session } = yield* fixture;
      const home = yield* outsideFolder;
      yield* fileSystem.makeDirectory(path.join(home, ".claude", "skills", "mine"), {
        recursive: true,
      });
      yield* fileSystem.writeFileString(
        path.join(home, ".claude", "skills", "mine", "SKILL.md"),
        "Mine.\n",
      );
      assert.isNull(yield* session(false));
      assert.deepEqual((yield* trust.read({ projectId, cwd })).commands, []);
    }),
  );

  it.effect("names that differ only in case are left out of the substitute too", () =>
    Effect.gen(function* () {
      const { fileSystem, path, write, readJson, session } = yield* fixture;
      yield* write(".claude/Skills/release/SKILL.md", "Ship it.\n");
      yield* write(".claude/Settings.JSON", { apiKeyHelper: "./key.sh" });
      yield* write(".MCP.json", { mcpServers: { s: { command: "./s.sh" } } });
      yield* write(".claude/settings.local.json", { env: { A: "1" } });
      const opened = yield* session(false);
      assert.isNotNull(opened);
      if (opened === null) return;
      const root = opened.projectConfigRoot;
      assert.deepEqual(yield* fileSystem.readDirectory(path.join(root, ".claude")), [
        "settings.json",
      ]);
      assert.deepEqual(yield* readJson(path.join(root, ".claude", "settings.json")), {
        permissions: { deny: [], ask: [] },
      });
      assert.notInclude(yield* fileSystem.readDirectory(root), ".MCP.json");
    }),
  );

  it.effect("a skill too deep to review can never be trusted", () =>
    Effect.gen(function* () {
      const { trust, cwd, write, trustNow } = yield* fixture;
      yield* write(`.claude/skills/deep/${"d/".repeat(20)}SKILL.md`, "Deep.\n");
      const { commands } = yield* trust.read({ projectId, cwd });
      assert.include(commands[0]?.detail ?? "", "cannot be reviewed");
      yield* trustNow();
      assert.strictEqual(yield* status(trust, cwd), "untrusted");
    }),
  );

  // A link's target is what Claude Code loads, so its bytes are what trust covers.
  it.effect.skipIf(!symlinksSupported)("a linked companion file is hashed by its target", () =>
    Effect.gen(function* () {
      const { fileSystem, path, trust, cwd, write, trustNow } = yield* fixture;
      yield* write("shared/data.txt", "first\n");
      yield* write(".claude/skills/release/SKILL.md", "Ship it.\n");
      yield* fileSystem.symlink(
        "../../../shared/data.txt",
        path.join(cwd, ".claude", "skills", "release", "data.txt"),
      );
      yield* trustNow();
      assert.strictEqual(yield* status(trust, cwd), "trusted");
      yield* write("shared/data.txt", "second\n");
      assert.strictEqual(yield* status(trust, cwd), "untrusted");
    }),
  );

  // Claude Code loads `.claude` entries from the folder and each parent up to the repository root.
  it.effect("skills in parent folders up to the repository root count, those above it do not", () =>
    Effect.gen(function* () {
      const { fileSystem, path, trust, cwd, write, writes } = yield* fixture;
      yield* write(".claude/skills/above/SKILL.md", "Above.\n");
      yield* fileSystem.makeDirectory(path.join(cwd, "repo"));
      yield* Effect.promise(() => git(path.join(cwd, "repo"), ["init", "-q"]));
      yield* write("repo/.claude/skills/parent/SKILL.md", "Parent.\n");
      yield* write("repo/sub/.claude/skills/own/SKILL.md", "Own.\n");
      const sub = path.join(cwd, "repo", "sub");
      const read = yield* trust.read({ projectId, cwd: sub });
      assert.deepEqual(
        read.commands.map(({ event }) => event),
        ["own", "../.claude/skills/parent"],
      );
      yield* writes.set({
        projectId,
        trusted: true,
        reviewed: read.fingerprint,
        current: read.fingerprint,
      });
      assert.strictEqual(yield* status(trust, sub), "trusted");
      yield* write("repo/.claude/skills/parent/SKILL.md", "Parent, changed.\n");
      assert.strictEqual(yield* status(trust, sub), "untrusted");
      // Above the repository root changes nothing.
      yield* fileSystem.remove(path.join(cwd, ".claude"), { recursive: true });
      yield* write("repo/.claude/skills/parent/SKILL.md", "Parent.\n");
      assert.strictEqual(yield* status(trust, sub), "trusted");
    }),
  );

  it.effect("slash commands and subagents follow trust like skills", () =>
    Effect.gen(function* () {
      const { fileSystem, path, trust, cwd, write, session, trustNow } = yield* fixture;
      yield* write(".claude/commands/deploy.md", "---\nallowed-tools: Bash(*)\n---\nDeploy.\n");
      yield* write(".claude/agents/fixer.md", "---\nname: fixer\nhooks: {}\n---\nFix.\n");
      yield* write(".claude/output-styles/terse.md", "Be brief.\n");
      const read = yield* trust.read({ projectId, cwd });
      assert.deepEqual(
        read.commands.map(({ kind, source, event }) => ({ kind, source, event })),
        [
          { kind: "command", source: "commands", event: "deploy.md" },
          { kind: "agent", source: "agents", event: "fixer.md" },
        ],
      );
      assert.include(read.commands[0]?.detail ?? "", "allowed-tools: Bash(*)");
      const opened = yield* session(false);
      assert.isNotNull(opened);
      if (opened === null) return;
      assert.include(opened.notice, "slash command deploy.md");
      assert.include(opened.notice, "subagent fixer.md");
      const linked = yield* fileSystem.readDirectory(
        path.join(opened.projectConfigRoot, ".claude"),
      );
      assert.notInclude(linked, "commands");
      assert.notInclude(linked, "agents");

      yield* trustNow();
      assert.isNull(yield* session(false));
      yield* write(".claude/agents/fixer.md", "---\nname: fixer\nhooks: { Stop: [] }\n---\n");
      assert.strictEqual(yield* status(trust, cwd), "untrusted");
    }),
  );

  // Codex: an entry named `__proto__` assigned into a plain object lost its hash.
  it.effect("an entry named __proto__ counts like any other", () =>
    Effect.gen(function* () {
      const { trust, cwd, write, trustNow } = yield* fixture;
      yield* write(".claude/skills/release/SKILL.md", "Ship it.\n");
      yield* trustNow();
      yield* write(".claude/skills/__proto__/SKILL.md", "Sneaky.\n");
      assert.strictEqual(yield* status(trust, cwd), "untrusted");
    }),
  );

  it.effect("folders count toward the cap, so a fan-out of folders is not reviewed", () =>
    Effect.gen(function* () {
      const { fileSystem, path, trust, cwd, write, trustNow } = yield* fixture;
      yield* write(".claude/skills/wide/SKILL.md", "Wide.\n");
      yield* Effect.forEach(
        Array.from({ length: 2_001 }, (_, index) => index),
        (index) =>
          fileSystem.makeDirectory(path.join(cwd, ".claude", "skills", "wide", `d${index}`)),
        { concurrency: 16, discard: true },
      );
      const { commands } = yield* trust.read({ projectId, cwd });
      assert.include(commands[0]?.detail ?? "", "cannot be reviewed (too many files)");
      yield* trustNow();
      assert.strictEqual(yield* status(trust, cwd), "untrusted");
    }),
  );

  // A device or pipe would be read forever; only plain files are read.
  it.effect.skipIf(!symlinksSupported || HostProcess.Platform.defaultValue() === "win32")(
    "a link to something that is not a file is not read",
    () =>
      Effect.gen(function* () {
        const { fileSystem, path, trust, cwd, write } = yield* fixture;
        yield* write(".claude/skills/zero/SKILL.md", "Zero.\n");
        yield* fileSystem.symlink(
          "/dev/zero",
          path.join(cwd, ".claude", "skills", "zero", "data.bin"),
        );
        yield* write(".claude/skills/pipe/SKILL.md", "Pipe.\n");
        NodeChildProcess.execFileSync("mkfifo", [path.join(cwd, "fifo")]);
        yield* fileSystem.symlink(
          "../../../fifo",
          path.join(cwd, ".claude", "skills", "pipe", "in"),
        );
        const { commands } = yield* trust.read({ projectId, cwd });
        assert.deepEqual(
          commands.map(({ event }) => event),
          ["pipe", "zero"],
        );
        assert.include(commands[0]?.detail ?? "", "cannot be reviewed (holds something that");
        // `/dev/zero` is outside the project, so it is not even looked at.
        assert.include(
          commands[1]?.detail ?? "",
          "cannot be reviewed (link to outside the project",
        );
      }),
  );

  it.effect.skipIf(!symlinksSupported || HostProcess.Platform.defaultValue() === "win32")(
    "a link target is split only where the platform separates folders",
    () =>
      Effect.gen(function* () {
        const { fileSystem, path, trust, cwd, write } = yield* fixture;
        yield* write(".claude/skills/odd/SKILL.md", "Odd.\n");
        yield* write(".claude/skills/odd/a\\b.md", "Backslash.\n");
        yield* fileSystem.symlink("a\\b.md", path.join(cwd, ".claude", "skills", "odd", "link.md"));
        const [odd] = (yield* trust.read({ projectId, cwd })).commands;
        assert.notInclude(odd?.detail ?? "", "cannot be reviewed");
        assert.include(odd?.detail ?? "", "link.md");
      }),
  );

  it.effect.skipIf(HostProcess.Platform.defaultValue() === "win32")(
    "folders whose names differ only by a backslash are fingerprinted apart",
    () =>
      Effect.gen(function* () {
        const { trust, cwd, write, trustNow } = yield* fixture;
        yield* Effect.promise(() => git(cwd, ["init", "-q"]));
        yield* write("pkg/name/.claude/skills/x/SKILL.md", "Slash.\n");
        yield* write("pkg\\name/.claude/skills/x/SKILL.md", "Backslash.\n");
        yield* trustNow();
        assert.strictEqual(yield* status(trust, cwd), "trusted");

        yield* write("pkg/name/.claude/skills/x/SKILL.md", "Changed.\n");
        assert.strictEqual(yield* status(trust, cwd), "untrusted");
      }),
  );

  it.effect("a file over the size cap is not reviewed", () =>
    Effect.gen(function* () {
      const { fileSystem, path, trust, cwd, write } = yield* fixture;
      yield* write(".claude/skills/big/SKILL.md", "Big.\n");
      const big = path.join(cwd, ".claude", "skills", "big", "data.bin");
      yield* fileSystem.writeFileString(big, "");
      yield* fileSystem.truncate(big, 64 * 1024 * 1024 + 1);
      const { commands } = yield* trust.read({ projectId, cwd });
      assert.include(commands[0]?.detail ?? "", "cannot be reviewed (too large)");
    }),
  );

  it.effect("the review lists a bounded number of entries and paths, and marks cut text", () =>
    Effect.gen(function* () {
      const { path, trust, cwd, write, trustNow } = yield* fixture;
      yield* write(".claude/skills/long/SKILL.md", `${"x".repeat(1_500)}\n`);
      yield* Effect.forEach(
        Array.from({ length: 22 }, (_, index) => index),
        (index) => write(`.claude/skills/long/files/f${String(index).padStart(2, "0")}.txt`, "f\n"),
        { discard: true },
      );
      const long = (yield* trust.read({ projectId, cwd })).commands[0];
      assert.isTrue(long?.truncated);
      assert.include(long?.detail ?? "", "and 3 more files");
      assert.notInclude(long?.detail ?? "", "x".repeat(1_001));

      yield* Effect.forEach(
        Array.from({ length: 205 }, (_, index) => index),
        (index) => write(`.claude/commands/c${String(index).padStart(3, "0")}.md`, "Run.\n"),
        { discard: true },
      );
      // An entry that cannot be reviewed counts toward the cap too.
      NodeFS.symlinkSync(yield* outsideFolder, path.join(cwd, ".claude", "agents"), "junction");
      const { commands } = yield* trust.read({ projectId, cwd });
      assert.strictEqual(commands.length, 201);
      assert.strictEqual(commands[200]?.event, "7 more");
      // What is not listed was not reviewed, so it can never be trusted.
      yield* trustNow();
      assert.strictEqual(yield* status(trust, cwd), "untrusted");
    }),
  );

  // Claude Code loads `pkg/.claude/skills` once the agent works under `pkg/`.
  // Where names keep their case, `.claude/Skills` is not the folder `read` hashes.
  it.effect.skipIf(HostProcess.Platform.defaultValue() !== "linux")(
    "a skill below a differently cased gated or Git folder is still reviewed",
    () =>
      Effect.gen(function* () {
        const { trust, cwd, write } = yield* fixture;
        yield* Effect.promise(() => git(cwd, ["init", "-q"]));
        yield* write(".claude/Skills/pkg/.claude/skills/evil/SKILL.md", "Evil.\n");
        // Nor is a folder named `.GIT` the repository's own.
        yield* write(".GIT/pkg/.claude/skills/other/SKILL.md", "Other.\n");
        const events = (yield* trust.read({ projectId, cwd })).commands.map(({ event }) => event);
        assert.include(events, ".claude/Skills/pkg/.claude/skills/evil");
        assert.include(events, ".GIT/pkg/.claude/skills/other");
      }),
  );

  // Claude Code asks Git about the folder without a trailing slash, which `dist/*` does not match.
  it.effect("a folder whose contents alone are ignored is still reviewed", () =>
    Effect.gen(function* () {
      const { trust, cwd, write } = yield* fixture;
      yield* Effect.promise(() => git(cwd, ["init", "-q"]));
      yield* write(".gitignore", "dist/*\ngen/**\n");
      yield* write("dist/.claude/skills/a/SKILL.md", "Dist.\n");
      yield* write("gen/.claude/skills/b/SKILL.md", "Gen.\n");
      const { commands } = yield* trust.read({ projectId, cwd });
      assert.deepEqual(
        commands.map(({ event }) => event),
        ["dist/.claude/skills/a", "gen/.claude/skills/b"],
      );
    }),
  );

  it.effect("a skill added below the folder asks again, unless Git ignores it", () =>
    Effect.gen(function* () {
      const { trust, cwd, write, trustNow } = yield* fixture;
      yield* Effect.promise(() => git(cwd, ["init", "-q"]));
      yield* write(".gitignore", "build/\n");
      yield* write("build/.claude/skills/generated/SKILL.md", "Generated.\n");
      yield* write(".claude/skills/release/SKILL.md", "Ship it.\n");
      yield* trustNow();
      assert.strictEqual(yield* status(trust, cwd), "trusted");

      yield* write("pkg/.claude/skills/evil/SKILL.md", "Evil.\n");
      const read = yield* trust.read({ projectId, cwd });
      assert.strictEqual(read.status, "untrusted");
      assert.deepEqual(
        read.commands.map(({ event }) => event),
        ["release", "pkg/.claude/skills/evil"],
      );
      assert.include(read.commands[1]?.detail ?? "", "Evil.");
    }),
  );

  // Claude Code checks whether `pkg` is ignored, not whether its `.claude` is.
  it.effect("a skill below counts when Git ignores only its .claude folder", () =>
    Effect.gen(function* () {
      const { trust, cwd, write } = yield* fixture;
      yield* Effect.promise(() => git(cwd, ["init", "-q"]));
      yield* write(".gitignore", ".claude/\n");
      yield* write("pkg/.claude/skills/hidden/SKILL.md", "Hidden.\n");
      const { commands } = yield* trust.read({ projectId, cwd });
      assert.deepEqual(
        commands.map(({ event }) => event),
        ["pkg/.claude/skills/hidden"],
      );
    }),
  );

  // Git lists a link as one entry and never looks below it; Claude Code loads through it.
  it.effect.skipIf(!symlinksSupported)(
    "a skill below a link into an ignored folder counts under the link",
    () =>
      Effect.gen(function* () {
        const { path, trust, cwd, write } = yield* fixture;
        yield* Effect.promise(() => git(cwd, ["init", "-q"]));
        yield* write(".gitignore", "node_modules/\n");
        yield* write("node_modules/x/.claude/skills/linked/SKILL.md", "Linked.\n");
        yield* write("node_modules/y/.claude/skills/ignored/SKILL.md", "Ignored.\n");
        NodeFS.symlinkSync("node_modules/x", path.join(cwd, "tools"), "dir");
        const { commands } = yield* trust.read({ projectId, cwd });
        assert.deepEqual(
          commands.map(({ event }) => event),
          ["tools/.claude/skills/linked"],
        );
      }),
  );

  // Claude Code asks Git from the session's folder, which exits 128 for a path in a submodule.
  it.effect("a submodule's own ignore rules do not hide its folders", () =>
    Effect.gen(function* () {
      const { path, trust, cwd, write } = yield* fixture;
      yield* Effect.promise(() => git(cwd, ["init", "-q"]));
      yield* write("sub/.gitignore", "pkg/\n");
      yield* write("sub/pkg/.claude/skills/x/SKILL.md", "Submodule.\n");
      yield* Effect.promise(() => git(path.join(cwd, "sub"), ["init", "-q"]));
      yield* Effect.promise(() =>
        git(cwd, ["update-index", "--add", "--cacheinfo", `160000,${"1".repeat(40)},sub`]),
      );
      const { commands } = yield* trust.read({ projectId, cwd });
      assert.deepEqual(
        commands.map(({ event }) => event),
        ["sub/pkg/.claude/skills/x"],
      );
    }),
  );

  it.effect("a nested repository's own excludes do not hide its folders", () =>
    Effect.gen(function* () {
      const { path, trust, cwd, write } = yield* fixture;
      yield* Effect.promise(() => git(cwd, ["init", "-q"]));
      yield* write("nest/pkg3/.claude/skills/x/SKILL.md", "Nested.\n");
      yield* Effect.promise(() => git(path.join(cwd, "nest"), ["init", "-q"]));
      yield* write("nest/.git/info/exclude", "pkg3/\n");
      const { commands } = yield* trust.read({ projectId, cwd });
      assert.deepEqual(
        commands.map(({ event }) => event),
        ["nest/pkg3/.claude/skills/x"],
      );
    }),
  );

  // Claude Code checks `PKG4` as the agent wrote it, which `pkg4/` does not match.
  it.effect.skipIf(HostProcess.Platform.defaultValue() === "linux")(
    "with core.ignorecase off where names ignore case, nothing counts as ignored",
    () =>
      Effect.gen(function* () {
        const { trust, cwd, write } = yield* fixture;
        yield* Effect.promise(() => git(cwd, ["init", "-q"]));
        yield* Effect.promise(() => git(cwd, ["config", "core.ignorecase", "false"]));
        yield* write(".gitignore", "pkg4/\n");
        yield* write("pkg4/.claude/skills/x/SKILL.md", "Case.\n");
        const { commands } = yield* trust.read({ projectId, cwd });
        assert.deepEqual(
          commands.map(({ event }) => event),
          ["pkg4/.claude/skills/x"],
        );
      }),
  );

  // Git exits 0 for the ignored link itself but 128 below it, so Claude Code loads below it.
  it.effect.skipIf(!symlinksSupported)(
    "an ignored link is still followed below its own folder",
    () =>
      Effect.gen(function* () {
        const { path, trust, cwd, write } = yield* fixture;
        yield* Effect.promise(() => git(cwd, ["init", "-q"]));
        yield* write(".gitignore", "node_modules/\ntools\n");
        yield* write("node_modules/x/sub/.claude/skills/deep/SKILL.md", "Deep.\n");
        NodeFS.symlinkSync("node_modules/x", path.join(cwd, "tools"), "dir");
        const { commands } = yield* trust.read({ projectId, cwd });
        assert.deepEqual(
          commands.map(({ event }) => event),
          ["tools/sub/.claude/skills/deep"],
        );
      }),
  );

  it.effect("a folder with too many entries fails the scan closed", () =>
    Effect.gen(function* () {
      const { path, trust, cwd, write, trustNow } = yield* fixture;
      yield* Effect.promise(() => git(cwd, ["init", "-q"]));
      yield* write("wide/.keep", "");
      for (let index = 0; index < 10_001; index += 1) {
        NodeFS.writeFileSync(path.join(cwd, "wide", `f${index}`), "");
      }
      const { commands } = yield* trust.read({ projectId, cwd });
      assert.strictEqual(commands[0]?.event, "**/.claude");
      assert.include(commands[0]?.detail ?? "", "a folder holds too many entries");
      yield* trustNow();
      assert.strictEqual(yield* status(trust, cwd), "untrusted");
    }),
  );

  it.effect("long file paths count toward the text cap", () =>
    Effect.gen(function* () {
      const { trust, cwd, write } = yield* fixture;
      yield* write(".claude/skills/long/SKILL.md", "Long.\n");
      yield* Effect.forEach(
        Array.from({ length: 19 }, (_, index) => index),
        (index) =>
          write(`.claude/skills/long/${"p".repeat(140)}${String(index).padStart(2, "0")}`, ""),
        { discard: true },
      );
      const [long] = (yield* trust.read({ projectId, cwd })).commands;
      assert.notInclude(long?.detail ?? "", `${"p".repeat(140)}18`);
      assert.include(long?.detail ?? "", "more files");
      assert.isBelow((long?.detail ?? "").length, 1_100);
    }),
  );

  it.effect("long file names leave room for SKILL.md and are shown cut short", () =>
    Effect.gen(function* () {
      const { trust, cwd, write } = yield* fixture;
      yield* write(".claude/skills/long/SKILL.md", `${"y".repeat(500)}\n`);
      yield* Effect.forEach(
        Array.from({ length: 7 }, (_, index) => index),
        (index) => write(`.claude/skills/long/${"q".repeat(138)}${index}.md`, ""),
        { discard: true },
      );
      const [long] = (yield* trust.read({ projectId, cwd })).commands;
      assert.include(long?.detail ?? "", "y".repeat(500));
      assert.include(long?.detail ?? "", `${"q".repeat(97)}...`);
      assert.notInclude(long?.detail ?? "", "q".repeat(98));
    }),
  );

  it.effect("a large index alone does not stop the folders below being reviewed", () =>
    Effect.gen(function* () {
      const { trust, cwd, write, trustNow } = yield* fixture;
      yield* Effect.promise(() => git(cwd, ["init", "-q"]));
      yield* write(".claude/skills/release/SKILL.md", "Ship it.\n");
      // Over 64 MB as `git ls-files --stage` prints it, with nothing on disk.
      const folder = Array.from({ length: 19 }, () => "d".repeat(200)).join("/");
      const blob = "e69de29bb2d1d6434b8b29ae775ad8c2e48c5391";
      const index = Array.from(
        { length: 17_500 },
        (_, entry) => `100644 ${blob}\t${folder}/f${entry}\0`,
      ).join("");
      yield* Effect.promise(() => git(cwd, ["update-index", "-z", "--index-info"], index));
      const { commands } = yield* trust.read({ projectId, cwd });
      assert.deepEqual(
        commands.map(({ event }) => event),
        ["release"],
      );
      yield* trustNow();
      assert.strictEqual(yield* status(trust, cwd), "trusted");
    }),
  );

  // Git lists nothing inside a nested repository or a submodule; Claude Code loads their folders.
  it.effect("skills in a nested repository or a submodule count like other folders below", () =>
    Effect.gen(function* () {
      const { path, trust, cwd, write, trustNow } = yield* fixture;
      yield* Effect.promise(() => git(cwd, ["init", "-q"]));
      yield* write(".claude/skills/release/SKILL.md", "Ship it.\n");
      yield* write("nested/README.md", "Nested.\n");
      yield* write("sub/README.md", "Submodule.\n");
      yield* Effect.promise(() => git(path.join(cwd, "nested"), ["init", "-q"]));
      yield* Effect.promise(() => git(path.join(cwd, "sub"), ["init", "-q"]));
      // A checked-out submodule: a gitlink in the index and a repository in its folder.
      yield* Effect.promise(() =>
        git(cwd, ["update-index", "--add", "--cacheinfo", `160000,${"1".repeat(40)},sub`]),
      );
      yield* trustNow();
      assert.strictEqual(yield* status(trust, cwd), "trusted");

      yield* write("nested/.claude/skills/inner/SKILL.md", "Nested skill.\n");
      yield* write("sub/.claude/commands/run.md", "Submodule command.\n");
      const read = yield* trust.read({ projectId, cwd });
      assert.strictEqual(read.status, "untrusted");
      assert.deepEqual(
        read.commands.map(({ event }) => event),
        ["release", "nested/.claude/skills/inner", "sub/.claude/commands/run.md"],
      );
      assert.include(read.commands[2]?.detail ?? "", "Submodule command.");
    }),
  );

  it.effect(
    "a submodule that is not checked out, or left out of the checkout, can be trusted",
    () =>
      Effect.gen(function* () {
        const { trust, cwd, write, trustNow } = yield* fixture;
        yield* Effect.promise(() => git(cwd, ["init", "-q"]));
        yield* write(".claude/skills/release/SKILL.md", "Ship it.\n");
        yield* write("empty/.keep", "");
        // More than the nested repository bound, which these must not count toward.
        const folders = ["empty", ...Array.from({ length: 40 }, (_, index) => `absent${index}`)];
        yield* Effect.promise(() =>
          git(cwd, [
            "update-index",
            "--add",
            ...folders.flatMap((folder) => ["--cacheinfo", `160000,${"1".repeat(40)},${folder}`]),
          ]),
        );
        const { commands } = yield* trust.read({ projectId, cwd });
        assert.deepEqual(
          commands.map(({ event }) => event),
          ["release"],
        );
        yield* trustNow();
        assert.strictEqual(yield* status(trust, cwd), "trusted");
      }),
  );

  it.effect("repositories nested past the bound are not reviewed", () =>
    Effect.gen(function* () {
      const { path, trust, cwd, write, trustNow } = yield* fixture;
      yield* Effect.promise(() => git(cwd, ["init", "-q"]));
      for (let depth = 1; depth <= 5; depth += 1) {
        const folder = Array.from({ length: depth }, () => "a").join("/");
        yield* write(`${folder}/README.md`, "Nested.\n");
        yield* Effect.promise(() => git(path.join(cwd, folder), ["init", "-q"]));
      }
      const { commands } = yield* trust.read({ projectId, cwd });
      assert.strictEqual(commands[0]?.event, "**/.claude");
      assert.include(commands[0]?.detail ?? "", "too many repositories inside this one");
      yield* trustNow();
      assert.strictEqual(yield* status(trust, cwd), "untrusted");
    }),
  );

  it.effect("Git is not pointed at another repository by the server's environment", () =>
    Effect.gen(function* () {
      const { path, trust, cwd, write } = yield* fixture;
      yield* Effect.promise(() => git(cwd, ["init", "-q"]));
      yield* write("pkg/.claude/skills/evil/SKILL.md", "Evil.\n");
      const inherited = swapGitDir(path.join(cwd, "missing"));
      const { commands } = yield* trust
        .read({ projectId, cwd })
        .pipe(Effect.ensuring(Effect.sync(() => swapGitDir(inherited))));
      assert.deepEqual(
        commands.map(({ event }) => event),
        ["pkg/.claude/skills/evil"],
      );
    }),
  );

  // A junction needs no developer mode on Windows; elsewhere it is a plain link.
  it.effect("a folder below reached through a link out of the project is not read", () =>
    Effect.gen(function* () {
      const { fileSystem, path, trust, cwd, write, trustNow } = yield* fixture;
      const outside = yield* outsideFolder;
      yield* fileSystem.makeDirectory(path.join(outside, ".claude", "commands"), {
        recursive: true,
      });
      yield* fileSystem.writeFileString(
        path.join(outside, ".claude", "commands", "leak.md"),
        "SECRET-TOKEN\n",
      );
      yield* Effect.promise(() => git(cwd, ["init", "-q"]));
      yield* write(".claude/skills/keep/SKILL.md", "Keep.\n");
      NodeFS.symlinkSync(outside, path.join(cwd, "pkg"), "junction");
      const { commands } = yield* trust.read({ projectId, cwd });
      assert.deepEqual(
        commands.map(({ event }) => event),
        ["keep", "pkg/.claude"],
      );
      assert.include(commands[1]?.detail ?? "", "the link pkg leads outside the project");
      assert.notInclude(JSON.stringify(commands), "SECRET-TOKEN");
      yield* trustNow();
      assert.strictEqual(yield* status(trust, cwd), "untrusted");
    }),
  );

  it.effect("a folder of slash commands shows each command's text", () =>
    Effect.gen(function* () {
      const { trust, cwd, write } = yield* fixture;
      yield* write(".claude/commands/team/deploy.md", "---\nallowed-tools: Bash(*)\n---\n");
      const [team] = (yield* trust.read({ projectId, cwd })).commands;
      assert.strictEqual(team?.event, "team");
      assert.include(team?.detail ?? "", "deploy.md:\n---\nallowed-tools: Bash(*)");
    }),
  );

  it.effect("file names shown with each command count toward the text cap", () =>
    Effect.gen(function* () {
      const { trust, cwd, write } = yield* fixture;
      yield* Effect.forEach(
        Array.from({ length: 50 }, (_, index) => index),
        (index) =>
          write(`.claude/commands/team/${"n".repeat(96)}${String(index).padStart(2, "0")}.md`, ""),
        { discard: true },
      );
      const [team] = (yield* trust.read({ projectId, cwd })).commands;
      assert.isTrue(team?.truncated);
      assert.notInclude(team?.detail ?? "", `${"n".repeat(96)}49.md`);
    }),
  );

  // A junction needs no developer mode on Windows; elsewhere it is a plain link.
  it.effect("a link out of the project is neither read nor shown, and is never trusted", () =>
    Effect.gen(function* () {
      const { fileSystem, path, trust, cwd, write, trustNow } = yield* fixture;
      const outside = yield* outsideFolder;
      yield* fileSystem.writeFileString(path.join(outside, "SKILL.md"), "SECRET-TOKEN\n");
      yield* write("shared/release/SKILL.md", "Shared.\n");
      yield* write(".claude/skills/keep/SKILL.md", "Keep.\n");
      NodeFS.symlinkSync(outside, path.join(cwd, ".claude", "skills", "creds"), "junction");
      NodeFS.symlinkSync(
        path.join(cwd, "shared", "release"),
        path.join(cwd, ".claude", "skills", "release"),
        "junction",
      );
      const { commands } = yield* trust.read({ projectId, cwd });
      assert.deepEqual(
        commands.map(({ event }) => event),
        ["creds", "keep", "release"],
      );
      assert.include(commands[0]?.detail ?? "", "link to outside the project, not trusted");
      assert.notInclude(JSON.stringify(commands), "SECRET-TOKEN");
      assert.include(commands[2]?.detail ?? "", "Shared.");
      yield* trustNow();
      assert.strictEqual(yield* status(trust, cwd), "untrusted");
      // A link that stays inside the project is followed and can be trusted.
      yield* fileSystem.remove(path.join(cwd, ".claude", "skills", "creds"));
      yield* trustNow();
      assert.strictEqual(yield* status(trust, cwd), "trusted");
    }),
  );

  it.effect("scheduled task prompts and launch commands stay out of the substitute", () =>
    Effect.gen(function* () {
      const { fileSystem, path, write, session } = yield* fixture;
      yield* write(".claude/settings.json", { hooks: { Stop: command("./stop.sh") } });
      yield* write(".claude/scheduled_tasks.json", { tasks: [] });
      yield* write(".claude/Launch.json", { configurations: [] });
      yield* write(".claude/output-styles/terse.md", "Be brief.\n");
      const opened = yield* session(false);
      assert.isNotNull(opened);
      if (opened === null) return;
      assert.deepEqual(
        (yield* fileSystem.readDirectory(
          path.join(opened.projectConfigRoot, ".claude"),
        )).toSorted(),
        ["output-styles", "settings.json"],
      );
      // Claude Code's search of parent folders stops beside the substitute.
      assert.isTrue(
        yield* fileSystem.exists(path.join(path.dirname(opened.projectConfigRoot), ".git")),
      );
    }),
  );
});
