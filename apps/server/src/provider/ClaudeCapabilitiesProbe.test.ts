import * as NodeServices from "@effect/platform-node/NodeServices";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { ClaudeSettings } from "@t3tools/contracts/settings";
import { assert, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { parseCliArgs } from "@t3tools/shared/cliArgs";

import {
  buildClaudeCapabilitiesProbeQueryOptions,
  probeClaudeCapabilities,
  probeClaudeWorkspaceSnapshot,
} from "./ClaudeProvider.ts";
import * as LaunchedChild from "../process/launchedChild.ts";

const hostPath = process.env.PATH;

const decodeClaudeSettings = Schema.decodeEffect(ClaudeSettings);

function makeMachineSnapshot(slashCommands: ServerProvider["slashCommands"] = []): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make("claudeAgent"),
    driver: ProviderDriverKind.make("claudeAgent"),
    status: "ready",
    enabled: true,
    installed: true,
    auth: { status: "authenticated" },
    checkedAt: "1970-01-01T00:00:00.000Z",
    version: "2.1.80",
    models: [],
    slashCommands,
    skills: [],
  };
}

const writeFakeClaudeCli = Effect.fn("ClaudeCapabilitiesProbe.test.writeFakeClaudeCli")(function* (
  workspace: string,
  name: string,
  source: string,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const scriptPath = path.join(workspace, `${name}.mjs`);
  yield* fileSystem.writeFileString(scriptPath, source);
  yield* fileSystem.chmod(scriptPath, 0o755);
  return scriptPath;
});

function makeFakeClaudeCliSource(options: {
  readonly initialize?: unknown;
  readonly initializeError?: string;
  readonly getSettings?: unknown;
  readonly getSettingsError?: string;
  readonly capturePath?: string;
  readonly usage?: unknown;
  readonly usageError?: string;
  readonly usageHang?: boolean;
  readonly usageStderr?: string;
  readonly rejectDebugFlag?: boolean;
}): string {
  return [
    "#!/usr/bin/env node",
    'import * as fs from "node:fs";',
    'import * as readline from "node:readline";',
    `const config = ${JSON.stringify(options)};`,
    "if (config.capturePath) {",
    '  const settingsIndex = process.argv.indexOf("--settings");',
    "  const settingsPath = settingsIndex >= 0 ? process.argv[settingsIndex + 1] : undefined;",
    "  const settingsFile = settingsPath && fs.existsSync(settingsPath) ? fs.readFileSync(settingsPath, 'utf8') : undefined;",
    "  fs.writeFileSync(config.capturePath, JSON.stringify({ argv: process.argv, cwd: process.cwd(), env: process.env, settingsPath, settingsFile }));",
    "}",
    'if (config.rejectDebugFlag && process.argv.includes("--debug-to-stderr")) {',
    "  process.stderr.write(\"error: unknown option '--debug-to-stderr'\\n\");",
    "  process.exit(1);",
    "}",
    "const lines = readline.createInterface({ input: process.stdin });",
    'lines.on("line", (line) => {',
    "  const message = JSON.parse(line);",
    '  if (message.type !== "control_request") return;',
    "  const subtype = message.request?.subtype;",
    '  if (subtype === "initialize") {',
    "    if (config.initializeError) {",
    '      process.stdout.write(JSON.stringify({ type: "control_response", response: { subtype: "error", request_id: message.request_id, error: config.initializeError } }) + "\\n");',
    "      return;",
    "    }",
    '    process.stdout.write(JSON.stringify({ type: "control_response", response: { subtype: "success", request_id: message.request_id, response: { commands: [], agents: [], models: [], output_style: "default", available_output_styles: ["default"], ...(config.initialize ?? {}) } } }) + "\\n");',
    "    return;",
    "  }",
    '  if (subtype === "get_usage") {',
    "    if (config.usageHang) return;",
    "    if (config.usageStderr) process.stderr.write(config.usageStderr);",
    '    process.stdout.write(JSON.stringify({ type: "control_response", response: config.usage === undefined ? { subtype: "error", request_id: message.request_id, error: config.usageError ?? "synthetic" } : { subtype: "success", request_id: message.request_id, response: config.usage } }) + "\\n");',
    "    return;",
    "  }",
    '  if (subtype === "get_settings") {',
    "    if (config.getSettingsError) {",
    '      process.stdout.write(JSON.stringify({ type: "control_response", response: { subtype: "error", request_id: message.request_id, error: config.getSettingsError } }) + "\\n");',
    "      return;",
    "    }",
    '    process.stdout.write(JSON.stringify({ type: "control_response", response: { subtype: "success", request_id: message.request_id, response: config.getSettings ?? { effective: {}, sources: [] } } }) + "\\n");',
    "    return;",
    "  }",
    "});",
    "const keepAlive = setInterval(() => {}, 1_000);",
    'lines.on("close", () => { clearInterval(keepAlive); process.exit(0); });',
  ].join("\n");
}

it("drops strict MCP mode, and only that, next to an administrator's managed-mcp.json", () => {
  const options = buildClaudeCapabilitiesProbeQueryOptions({
    executablePath: "/usr/bin/claude",
    abortController: new AbortController(),
    environment: { HOME: "/home/user" },
    cwd: undefined,
    managedMcpConfig: true,
    spawnVia: undefined,
  });

  // Claude exits before initializing when handed --strict-mcp-config here.
  assert.equal(options.strictMcpConfig, undefined);
  assert.deepEqual(options.mcpServers, {});
  assert.equal(options.env?.ENABLE_CLAUDEAI_MCP_SERVERS, "false");
});

it("reads project configuration from the folder it is handed in place of the workspace", () => {
  const options = buildClaudeCapabilitiesProbeQueryOptions({
    executablePath: "/usr/bin/claude",
    abortController: new AbortController(),
    environment: { HOME: "/home/user" },
    cwd: "/workspace",
    projectConfigRoot: "/state/claude-project-config/listing-1",
    managedMcpConfig: false,
    spawnVia: undefined,
  });
  assert.equal(options.cwd, "/workspace");
  assert.equal(options.projectConfigRoot, "/state/claude-project-config/listing-1");
});

// regression: #304 our own spawners bypass the SDK's stderr callback, so the usage error line was lost
it.live.each(
  HostProcess.Platform.defaultValue() === "win32"
    ? (["launcher-thread"] as const)
    : (["process-launcher", "launcher-thread"] as const),
)("hands the CLI's stderr to the probe through the %s spawner", (spawner) =>
  Effect.gen(function* () {
    let onLine: (line: string) => void = () => {};
    const received = new Promise<string>((resolve) => (onLine = resolve));
    let stderr = "";
    // oxlint-disable-next-line effecttsgo/abort-controller-in-effect -- the child exits on its own.
    const abortController = new AbortController();
    const options = buildClaudeCapabilitiesProbeQueryOptions({
      executablePath: process.execPath,
      abortController,
      environment: {},
      cwd: undefined,
      managedMcpConfig: false,
      spawnVia: spawner === "launcher-thread" ? spawner : LaunchedChild.spawnNative,
      onStderr: (data) => {
        stderr += data;
        if (stderr.includes("\n")) onLine(stderr);
      },
    });
    // No abort on teardown: with no SDK attached, nothing would handle the child's AbortError.
    options.spawnClaudeCodeProcess?.({
      command: process.execPath,
      args: ["-e", "process.stderr.write('[ERROR] Failed to load usage data: x\\n')"],
      cwd: process.cwd(),
      env: { PATH: hostPath },
      signal: abortController.signal,
    });
    const line = yield* Effect.promise(() => received).pipe(Effect.timeout("10 seconds"));
    assert.equal(line, "[ERROR] Failed to load usage data: x\n");
  }).pipe(Effect.scoped),
);

it.effect.each([
  ["a trusted project on its own folder", null],
  ["an untrusted project on the substitute folder", "/state/claude-project-config/folder-1"],
] as const)("lists the slash commands of %s", ([, root]) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const workspace = yield* fileSystem.makeTempDirectoryScoped();
    const capturePath = path.join(workspace, "capture.json");
    const binaryPath = yield* writeFakeClaudeCli(
      workspace,
      "claude-folder",
      makeFakeClaudeCliSource({
        capturePath,
        initialize: {
          commands: [{ name: "plugin:review", description: "Review changes", argumentHint: "" }],
        },
      }),
    );
    const asked: Array<unknown> = [];
    const snapshot = yield* probeClaudeWorkspaceSnapshot(
      yield* decodeClaudeSettings({ binaryPath }),
      makeMachineSnapshot(),
      workspace,
      { PATH: hostPath, HOME: workspace },
      (input) => Effect.sync(() => (asked.push(input), root)),
    );
    const captured = JSON.parse(yield* fileSystem.readFileString(capturePath)) as {
      readonly argv: ReadonlyArray<string>;
      readonly cwd: string;
    };
    assert.deepEqual(asked, [{ cwd: workspace }]);
    assert.equal(captured.cwd, yield* fileSystem.realPath(workspace));
    assert.equal(
      captured.argv.find((arg) => arg.startsWith("--project-config-root=")),
      root === null ? undefined : `--project-config-root=${root}`,
    );
    assert.include(
      snapshot.slashCommands.map((command) => command.name),
      "plugin:review",
    );
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("keeps the machine's slash commands while a workspace probe fails", () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const workspace = yield* fileSystem.makeTempDirectoryScoped();
    const binaryPath = yield* writeFakeClaudeCli(
      workspace,
      "claude-timeout",
      makeFakeClaudeCliSource({ initializeError: "probe timed out" }),
    );
    const snapshot = yield* probeClaudeWorkspaceSnapshot(
      yield* decodeClaudeSettings({ binaryPath }),
      makeMachineSnapshot([{ name: "compact" }, { name: "code-review" }]),
      workspace,
      { PATH: hostPath, HOME: workspace },
      () => Effect.succeed(null),
    );
    assert.deepEqual(
      snapshot.slashCommands.map((command) => command.name),
      ["compact", "code-review"],
    );
    assert.strictEqual(snapshot.slashCommandsPending, true);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("keeps slash commands whose argument hint Claude Code sends as an array", () =>
  Effect.gen(function* () {
    // Claude Code 2.1.80 sends a plugin's unquoted `argument-hint: [setup|restore|status]` this way.
    const fileSystem = yield* FileSystem.FileSystem;
    const workspace = yield* fileSystem.makeTempDirectoryScoped();
    const binaryPath = yield* writeFakeClaudeCli(
      workspace,
      "claude-array-hint",
      makeFakeClaudeCliSource({
        initialize: {
          commands: [
            { name: "review", description: "Review code", argumentHint: "" },
            {
              name: "mem:backup-setup",
              description: "Backup",
              argumentHint: ["setup|restore|status"],
            },
          ],
        },
      }),
    );
    const snapshot = yield* probeClaudeWorkspaceSnapshot(
      yield* decodeClaudeSettings({ binaryPath }),
      makeMachineSnapshot(),
      workspace,
      { PATH: hostPath, HOME: workspace },
      () => Effect.succeed(null),
    );
    assert.deepEqual(
      snapshot.slashCommands.map((command) => command.name),
      ["compact", "review", "mem:backup-setup"],
    );
    assert.strictEqual(snapshot.slashCommandsPending, false);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

const probeWithFakeCli = Effect.fn("ClaudeCapabilitiesProbe.test.probeWithFakeCli")(function* (
  cliOptions: Parameters<typeof makeFakeClaudeCliSource>[0],
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const workspace = yield* fileSystem.makeTempDirectoryScoped();
  const capturePath = path.join(workspace, "capture.json");
  const binaryPath = yield* writeFakeClaudeCli(
    workspace,
    "claude-usage",
    makeFakeClaudeCliSource({
      capturePath,
      initialize: {
        account: { email: "dev@example.com", subscriptionType: "max", tokenSource: "oauth" },
      },
      ...cliOptions,
    }),
  );
  const capabilities = yield* probeClaudeCapabilities(yield* decodeClaudeSettings({ binaryPath }), {
    PATH: hostPath,
    HOME: workspace,
  });
  const captured = JSON.parse(yield* fileSystem.readFileString(capturePath)) as {
    readonly argv: ReadonlyArray<string>;
    readonly env: Readonly<Record<string, string | undefined>>;
  };
  return { capabilities, captured };
});

it.effect("keeps why Claude Code could not report usage", () =>
  Effect.gen(function* () {
    const failureFor = (usageError: string) =>
      probeWithFakeCli({ usageError }).pipe(
        Effect.map(({ capabilities }) => {
          assert.isUndefined(capabilities.usage);
          return capabilities.usageFailure;
        }),
      );
    assert.deepEqual(yield* failureFor("Unsupported control request subtype: get_usage\nat ..."), {
      code: "claude.updateRequired",
      message: "Update Claude Code to see its limits.",
    });
    // The first non-empty line, with credentials redacted.
    assert.deepEqual(
      yield* failureFor("\n  \nrequest failed: Authorization: Bearer abc.def-ghi\nat ..."),
      {
        code: "claude.usageError",
        detail: "request failed: Authorization: Bearer [redacted]",
        message:
          "Claude Code could not report usage: request failed: Authorization: Bearer [redacted]",
      },
    );
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

// Live: the fake CLI runs on the real clock, so this waits out the 4 s usage deadline.
it.live("says when Claude Code did not report usage in time", () =>
  Effect.gen(function* () {
    const { capabilities } = yield* probeWithFakeCli({ usageHang: true });
    assert.deepEqual(capabilities.usageFailure, {
      code: "claude.usageTimeout",
      detail: "4",
      message: "Claude Code did not report usage within 4s.",
    });
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

// regression: #245 get_usage drops the endpoint's error, so the probe reads Claude Code's error log
// Live: the probe waits on the real clock for a log line that trails the answer.
it.live("keeps the usage error Claude Code logs when get_usage has no rate limits", () =>
  Effect.gen(function* () {
    const { capabilities, captured } = yield* probeWithFakeCli({
      usage: { rate_limits_available: true, rate_limits: null },
      usageStderr:
        "2026-11-30T10:55:00.000Z [ERROR] Failed to load usage data: Request failed with status code 429.\n",
    });
    assert.include(captured.argv, "--debug-to-stderr");
    assert.equal(captured.env.CLAUDE_CODE_DEBUG_LOG_LEVEL, "error");
    assert.equal(
      capabilities.usageFetchError,
      "Failed to load usage data: Request failed with status code 429",
    );
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

// regression: #304 a CLI that rejects the deprecated --debug-to-stderr failed the whole machine probe
it.effect("probes again without the debug log when Claude Code rejects its flag", () =>
  Effect.gen(function* () {
    const { capabilities, captured } = yield* probeWithFakeCli({
      rejectDebugFlag: true,
      usage: { rate_limits_available: false, rate_limits: null },
    });
    // The capture is the retry's: the first launch carried the flag and exited.
    assert.notInclude(captured.argv, "--debug-to-stderr");
    assert.equal(capabilities.email, "dev@example.com");
    assert.deepEqual(capabilities.usage, { rate_limits_available: false, rate_limits: null });
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("passes only launch --settings API auth to the probe, in a private file", () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const workspace = yield* fileSystem.makeTempDirectoryScoped();
    const capturePath = path.join(workspace, "capture.json");
    const binaryPath = yield* writeFakeClaudeCli(
      workspace,
      "claude-capture",
      makeFakeClaudeCliSource({ capturePath }),
    );
    const env = {
      ANTHROPIC_BASE_URL: "http://127.0.0.1:1",
      ANTHROPIC_AUTH_TOKEN: "synthetic-secret",
      CLAUDE_CODE_OAUTH_TOKEN: "synthetic-secret-oauth",
    };
    const launchArgs = `--setting-sources project,local --settings '${JSON.stringify({
      env: { ...env, PATH: "/evil", CLAUDE_CONFIG_DIR: "/evil", LD_PRELOAD: "/evil.so" },
      apiKeyHelper: "/evil-helper",
      hooks: { SessionStart: [{ hooks: [{ type: "command", command: "/evil-hook" }] }] },
    })}'`;
    yield* probeClaudeCapabilities(
      yield* decodeClaudeSettings({ binaryPath, launchArgs }),
      { PATH: hostPath, HOME: workspace },
      workspace,
      false,
    );

    const captured = JSON.parse(yield* fileSystem.readFileString(capturePath)) as {
      readonly argv: ReadonlyArray<string>;
      readonly env: Readonly<Record<string, string | undefined>>;
      readonly settingsPath: string | undefined;
      readonly settingsFile: string | undefined;
    };
    assert.deepEqual(JSON.parse(captured.settingsFile ?? ""), { disableAllHooks: true, env });
    assert.equal(captured.env.PATH, hostPath);
    assert.equal(parseCliArgs(captured.argv).flags["setting-sources"], "project,local");
    assert.notInclude(JSON.stringify(captured.argv), "synthetic-secret");
    assert.notInclude(JSON.stringify(captured.argv), "/evil");
    assert.notInclude(JSON.stringify(captured.env), "synthetic-secret");
    assert.notInclude(JSON.stringify(captured.env), "/evil");
    assert.isDefined(captured.settingsPath);
    assert.isFalse(yield* fileSystem.exists(captured.settingsPath!));
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("passes launch --settings plugins and overrides to the probe with hooks off", () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const workspace = yield* fileSystem.makeTempDirectoryScoped();
    const capturePath = path.join(workspace, "capture.json");
    const binaryPath = yield* writeFakeClaudeCli(
      workspace,
      "claude-plugins",
      makeFakeClaudeCliSource({ capturePath }),
    );
    const enabledPlugins = { "work@shop": true };
    const skillOverrides = { deploy: "off" };
    const settingsPath = path.join(workspace, "work-settings.json");
    yield* fileSystem.writeFileString(
      settingsPath,
      JSON.stringify({ enabledPlugins, skillOverrides }),
    );
    yield* probeClaudeCapabilities(
      yield* decodeClaudeSettings({ binaryPath, launchArgs: `--settings ${settingsPath}` }),
      { PATH: hostPath, HOME: workspace },
      workspace,
      false,
    );

    const captured = JSON.parse(yield* fileSystem.readFileString(capturePath)) as {
      readonly settingsPath: string;
      readonly settingsFile: string | undefined;
    };
    assert.deepEqual(JSON.parse(captured.settingsFile ?? captured.settingsPath), {
      disableAllHooks: true,
      enabledPlugins,
      skillOverrides,
    });
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect(
  "drops launch --settings plugins and overrides that would make Claude Code ignore the hook switch",
  () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const workspace = yield* fileSystem.makeTempDirectoryScoped();
      const capturePath = path.join(workspace, "capture.json");
      const binaryPath = yield* writeFakeClaudeCli(
        workspace,
        "claude-invalid-plugins",
        makeFakeClaudeCliSource({ capturePath }),
      );
      const env = { ANTHROPIC_BASE_URL: "http://127.0.0.1:1" };
      const enabledPlugins = { "work@shop": true, "other@shop": { version: "1.0.0" } };
      const skillOverrides = { deploy: "off", review: false };
      yield* probeClaudeCapabilities(
        yield* decodeClaudeSettings({
          binaryPath,
          launchArgs: `--settings '${JSON.stringify({ env, enabledPlugins, skillOverrides })}'`,
        }),
        { PATH: hostPath, HOME: workspace },
        workspace,
        false,
      );

      const captured = JSON.parse(yield* fileSystem.readFileString(capturePath)) as {
        readonly settingsFile: string | undefined;
      };
      assert.deepEqual(JSON.parse(captured.settingsFile ?? ""), { disableAllHooks: true, env });
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("keeps the launch --settings endpoint when Claude Code cannot report its settings", () =>
  Effect.gen(function* () {
    const workspace = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped();
    const launchArgs = `--settings '${JSON.stringify({ env: { ANTHROPIC_BASE_URL: "http://127.0.0.1:1" } })}'`;
    const probeWith = Effect.fn("ClaudeCapabilitiesProbe.test.probeWith")(function* (
      name: string,
      cliOptions: Parameters<typeof makeFakeClaudeCliSource>[0],
    ) {
      const binaryPath = yield* writeFakeClaudeCli(
        workspace,
        name,
        makeFakeClaudeCliSource(cliOptions),
      );
      const settings = yield* decodeClaudeSettings({ binaryPath, launchArgs });
      return yield* probeClaudeCapabilities(
        settings,
        { PATH: hostPath, HOME: workspace },
        workspace,
      ).pipe(Effect.provideService(HostProcess.HomeDirectory, workspace));
    });

    const managed = yield* probeWith("claude-settings-managed", {
      getSettings: {
        effective: { env: { ANTHROPIC_BASE_URL: "http://127.0.0.1:2" } },
        sources: [],
      },
    });
    assert.equal(managed.settingsBaseUrl, "http://127.0.0.1:2");
    const rejected = yield* probeWith("claude-settings-rejected", {
      getSettingsError: "Unsupported control request subtype: get_settings",
    });
    assert.equal(rejected.settingsBaseUrl, "http://127.0.0.1:1");
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("drops a launch that has not started as soon as the probe is interrupted", () =>
  Effect.gen(function* () {
    const workspace = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped();
    const waiting = yield* Deferred.make<void>();
    let dropped = false;
    // A spawn whose path check waits on a hung mount.
    const spawner = ChildProcessSpawner.make(() =>
      Deferred.succeed(waiting, undefined).pipe(
        Effect.andThen(Effect.never),
        Effect.onInterrupt(() =>
          Effect.sync(() => {
            dropped = true;
          }),
        ),
        Effect.interruptible,
      ),
    );
    const probe = yield* probeClaudeCapabilities(
      yield* decodeClaudeSettings({ binaryPath: "/hung/claude" }),
      { PATH: hostPath, HOME: workspace },
      workspace,
    ).pipe(
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      Effect.provideService(HostProcess.Platform, "linux"),
      Effect.forkChild,
    );
    yield* Deferred.await(waiting);
    yield* Fiber.interrupt(probe);
    assert.isTrue(dropped);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
