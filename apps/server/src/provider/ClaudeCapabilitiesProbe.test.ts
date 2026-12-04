// @effect-diagnostics nodeBuiltinImport:off - cleanup uses Node's retrying rm, which the FileSystem service does not expose.
import * as NodeServices from "@effect/platform-node/NodeServices";
import { ClaudeSettings, type ServerProvider } from "@t3tools/contracts";
import { vi } from "vite-plus/test";
import * as ClaudeSdk from "@anthropic-ai/claude-agent-sdk";
import { assert, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Schema from "effect/Schema";
import * as TestClock from "effect/testing/TestClock";

import {
  buildClaudeCapabilitiesProbeQueryOptions,
  probeClaudeCapabilities,
  probeClaudeWorkspaceSnapshot,
  spawnClaudeProbeThroughLauncher,
} from "./ClaudeProvider.ts";
import * as LaunchedChild from "../process/launchedChild.ts";
import * as NonBlockingSpawner from "../process/NonBlockingSpawner.ts";

vi.mock("@anthropic-ai/claude-agent-sdk", { spy: true });

const hostPath = process.env.PATH;

const decodeClaudeSettings = Schema.decodeEffect(ClaudeSettings);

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

// A shell trampoline would not do: dash drops the exported function, and the launcher exits 127.
it.live.skipIf(HostProcess.Platform.defaultValue() !== "linux")(
  "starts a Bash launcher that calls an exported function in the probe's workspace",
  () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const workspace = yield* fileSystem.realPath(yield* fileSystem.makeTempDirectoryScoped());
      yield* fileSystem.writeFileString(`${workspace}/claude`, '#!/bin/bash\nt3_launch "$@"\n');
      yield* fileSystem.chmod(`${workspace}/claude`, 0o755);
      const launch = LaunchedChild.makeLaunch(yield* ChildProcessSpawner.ChildProcessSpawner);
      const child = spawnClaudeProbeThroughLauncher(launch)({
        command: "claude",
        args: ["--probe"],
        cwd: workspace,
        env: { PATH: `.:${hostPath}`, "BASH_FUNC_t3_launch%%": '() { echo "$PWD $@"; }' },
        // @effect-diagnostics-next-line abortControllerInEffect:off - The launcher exits on its own.
        signal: new AbortController().signal,
      });
      const output = yield* Effect.promise(() => child.stdout.setEncoding("utf8").toArray());
      assert.equal(output.join(""), `${workspace} --probe\n`);
    }).pipe(
      Effect.scoped,
      Effect.provide(NonBlockingSpawner.layer.pipe(Layer.provideMerge(NodeServices.layer))),
    ),
);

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
    // @effect-diagnostics-next-line abortControllerInEffect:off - The child exits on its own.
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

it.effect("reports a deleted worktree's scan as finished, not pending", () =>
  Effect.gen(function* () {
    const snapshot = yield* probeClaudeWorkspaceSnapshot(
      yield* decodeClaudeSettings({}),
      { skills: [], slashCommands: [{ name: "code-review" }] } as unknown as ServerProvider,
      "/nonexistent/t3-deleted-worktree",
      { HOME: "/nonexistent/t3-home" },
      () => Effect.succeed(null),
    );
    assert.strictEqual(snapshot.slashCommandsPending, false);
    // Nothing will ever rescan this cwd, so the machine's commands are all it gets.
    assert.deepEqual(
      snapshot.slashCommands.map((command) => command.name),
      ["compact", "code-review"],
    );
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect.each([
  ["a trusted project on its own folder", null],
  ["an untrusted project on the substitute folder", "/state/claude-project-config/folder-1"],
] as const)("lists the slash commands of %s", ([, root]) =>
  Effect.gen(function* () {
    let options: ClaudeSdk.Options | undefined;
    const query = vi.spyOn(ClaudeSdk, "query").mockImplementation((input) => {
      options = input.options;
      return {
        initializationResult: async () => ({
          commands: [{ name: "plugin:review", description: "Review changes", argumentHint: "" }],
          models: [],
        }),
      } as unknown as ReturnType<typeof ClaudeSdk.query>;
    });
    yield* Effect.addFinalizer(() => Effect.sync(() => query.mockRestore()));
    const fileSystem = yield* FileSystem.FileSystem;
    const cwd = yield* fileSystem.makeTempDirectoryScoped();
    const asked: Array<unknown> = [];
    const snapshot = yield* probeClaudeWorkspaceSnapshot(
      yield* decodeClaudeSettings({ binaryPath: "claude" }),
      { skills: [], slashCommands: [] } as unknown as ServerProvider,
      cwd,
      {
        PATH: (yield* HostProcess.Environment).PATH,
        CLAUDE_CONFIG_DIR: yield* fileSystem.makeTempDirectoryScoped(),
      },
      (input) => Effect.sync(() => (asked.push(input), root)),
    );
    assert.deepEqual(asked, [{ cwd }]);
    assert.equal(options?.cwd, cwd);
    assert.equal(options?.projectConfigRoot, root ?? undefined);
    assert.include(
      snapshot.slashCommands.map((command) => command.name),
      "plugin:review",
    );
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("keeps the machine's slash commands while a workspace probe fails", () =>
  Effect.gen(function* () {
    const query = vi.spyOn(ClaudeSdk, "query").mockImplementation(
      () =>
        ({
          initializationResult: () => Promise.reject(new Error("probe timed out")),
        }) as unknown as ReturnType<typeof ClaudeSdk.query>,
    );
    yield* Effect.addFinalizer(() => Effect.sync(() => query.mockRestore()));
    const fileSystem = yield* FileSystem.FileSystem;
    const workspace = yield* fileSystem.makeTempDirectoryScoped();
    const snapshot = yield* probeClaudeWorkspaceSnapshot(
      yield* decodeClaudeSettings({ binaryPath: "claude" }),
      {
        skills: [],
        slashCommands: [{ name: "compact" }, { name: "code-review" }],
      } as unknown as ServerProvider,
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

it.effect("keeps the probe subprocess alive while gateway model discovery can finish", () =>
  Effect.gen(function* () {
    let abortSignal: AbortSignal | undefined;
    const query = vi.spyOn(ClaudeSdk, "query").mockImplementation(({ options }) => {
      abortSignal = options?.abortController?.signal;
      return {
        initializationResult: async () => ({
          account: { email: "dev@example.com", subscriptionType: "pro", tokenSource: "oauth" },
          commands: [{ name: "review", description: "Review changes", argumentHint: "[path]" }],
          models: [{ value: "gateway/claude-relay", displayName: "Relay", description: "" }],
        }),
        usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET: () =>
          new Promise((_, reject) => reject(new Error("usage unavailable"))),
      } as ReturnType<typeof ClaudeSdk.query>;
    });
    yield* Effect.addFinalizer(() => Effect.sync(() => query.mockRestore()));
    const fileSystem = yield* FileSystem.FileSystem;
    const configDir = yield* fileSystem.makeTempDirectoryScoped();
    // Claude Code also reads these from settings.json, which is where gateway users set them.
    yield* fileSystem.writeFileString(
      `${configDir}/settings.json`,
      JSON.stringify({
        env: {
          ANTHROPIC_BASE_URL: "https://gateway.example",
          CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY: "1",
        },
      }),
    );
    const capabilities = yield* probeClaudeCapabilities(
      yield* decodeClaudeSettings({ binaryPath: "claude" }),
      { PATH: (yield* HostProcess.Environment).PATH, CLAUDE_CONFIG_DIR: configDir },
    );
    assert.deepEqual(
      capabilities.models?.map((model) => model.value),
      ["gateway/claude-relay"],
    );
    assert.equal(abortSignal?.aborted, false);
    yield* TestClock.adjust("3 seconds");
    assert.equal(abortSignal?.aborted, true);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

const probeWithUsage = (usage: () => Promise<never>) =>
  Effect.gen(function* () {
    const query = vi.spyOn(ClaudeSdk, "query").mockImplementation(
      () =>
        ({
          initializationResult: async () => ({
            account: { email: "dev@example.com", subscriptionType: "max", tokenSource: "oauth" },
            commands: [],
          }),
          usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET: usage,
        }) as unknown as ReturnType<typeof ClaudeSdk.query>,
    );
    yield* Effect.addFinalizer(() => Effect.sync(() => query.mockRestore()));
    return yield* probeClaudeCapabilities(yield* decodeClaudeSettings({ binaryPath: "claude" }), {
      PATH: (yield* HostProcess.Environment).PATH,
    });
  });

it.effect("keeps why Claude Code could not report usage", () =>
  Effect.gen(function* () {
    const failureFor = (error: string) =>
      probeWithUsage(() => Promise.reject(new Error(error))).pipe(
        Effect.map((capabilities) => {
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

it.effect("says when Claude Code did not report usage in time", () =>
  Effect.gen(function* () {
    let requested: () => void = () => {};
    const usageRequested = new Promise<void>((resolve) => (requested = resolve));
    const fiber = yield* probeWithUsage(() => {
      requested();
      return new Promise<never>(() => {});
    }).pipe(Effect.forkChild);
    yield* Effect.promise(() => usageRequested);
    yield* TestClock.adjust("5 seconds");
    const capabilities = yield* Fiber.join(fiber);
    assert.deepEqual(capabilities.usageFailure, {
      code: "claude.usageTimeout",
      detail: "4",
      message: "Claude Code did not report usage within 4s.",
    });
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

// regression: #245 get_usage drops the endpoint's error, so the probe reads Claude Code's error log
it.effect("keeps the usage error Claude Code logs when get_usage has no rate limits", () =>
  Effect.gen(function* () {
    let options: ClaudeSdk.Options | undefined;
    const query = vi.spyOn(ClaudeSdk, "query").mockImplementation((input) => {
      options = input.options;
      return {
        initializationResult: async () => ({
          account: { email: "dev@example.com", subscriptionType: "max", tokenSource: "oauth" },
          commands: [],
        }),
        usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET: async () => {
          options?.stderr?.(
            "2026-11-30T10:55:00.000Z [ERROR] Failed to load usage data: Request failed with status code 429.\n",
          );
          return { rate_limits_available: true, rate_limits: null };
        },
      } as unknown as ReturnType<typeof ClaudeSdk.query>;
    });
    yield* Effect.addFinalizer(() => Effect.sync(() => query.mockRestore()));
    const capabilities = yield* probeClaudeCapabilities(
      yield* decodeClaudeSettings({ binaryPath: "claude" }),
      { PATH: (yield* HostProcess.Environment).PATH },
    );
    assert.deepEqual(options?.extraArgs, { "debug-to-stderr": null });
    assert.equal(options?.env?.CLAUDE_CODE_DEBUG_LOG_LEVEL, "error");
    assert.equal(
      capabilities.usageFetchError,
      "Failed to load usage data: Request failed with status code 429",
    );
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

// regression: #304 a CLI that rejects the deprecated --debug-to-stderr failed the whole machine probe
it.effect("probes again without the debug log when Claude Code rejects its flag", () =>
  Effect.gen(function* () {
    const calls: Array<ClaudeSdk.Options["extraArgs"]> = [];
    const query = vi.spyOn(ClaudeSdk, "query").mockImplementation((input) => {
      const options = input.options;
      calls.push(options?.extraArgs);
      const rejected = options?.extraArgs?.["debug-to-stderr"] !== undefined;
      if (rejected) options?.stderr?.("error: unknown option '--debug-to-stderr'\n");
      return {
        initializationResult: async () => {
          if (rejected) throw new Error("Claude Code process exited with code 1");
          return {
            account: { email: "dev@example.com", subscriptionType: "max", tokenSource: "oauth" },
            commands: [],
          };
        },
        usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET: async () => ({
          rate_limits_available: false,
          rate_limits: null,
        }),
      } as unknown as ReturnType<typeof ClaudeSdk.query>;
    });
    yield* Effect.addFinalizer(() => Effect.sync(() => query.mockRestore()));
    const capabilities = yield* probeClaudeCapabilities(
      yield* decodeClaudeSettings({ binaryPath: "claude" }),
      { PATH: (yield* HostProcess.Environment).PATH },
    );
    assert.deepEqual(calls, [{ "debug-to-stderr": null }, undefined]);
    assert.equal(capabilities.email, "dev@example.com");
    assert.deepEqual(capabilities.usage, { rate_limits_available: false, rate_limits: null });
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
