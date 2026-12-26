// oxlint-disable effecttsgo/node-builtin-import -- A real redirecting HTTP server proves the embedder refuses redirects.
import * as NodeHttp from "node:http";

import * as ClaudeSdk from "@anthropic-ai/claude-agent-sdk";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { AuthSessionId, EnvironmentId, ProjectId, RunId } from "@t3tools/contracts/baseSchemas";
import { InferenceServerId } from "@t3tools/contracts/inference";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import type { ClaudeSettings } from "@t3tools/contracts/settings";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as ProviderEventLoggers from "@t3tools/provider-core/server/ProviderEventLoggers";
import * as ProviderLatestVersions from "@t3tools/provider-core/server/ProviderLatestVersions";
import { withUsageAccess } from "@t3tools/provider-core/server/usageLimits";
import * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Sink from "effect/Sink";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as TestClock from "effect/testing/TestClock";
import * as McpServer from "effect/ai/McpServer";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import { vi } from "vite-plus/test";

import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import * as BackgroundPolicy from "../../background/BackgroundPolicy.ts";
import * as ServerConfig from "../../config.ts";
import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import * as MilestoneHub from "../../milestones/MilestoneHub.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import * as PortScanner from "../../preview/PortScanner.ts";
import {
  makeAntigravityUsageProbe,
  withAntigravityUsageAccess,
} from "../../provider/antigravityUsageLimits.ts";
import { ClaudeDriver, type ClaudeDriverEnv } from "../../provider/Drivers/ClaudeDriver.ts";
import * as ModelManifest from "../../provider/ModelManifest.ts";
import * as ProviderHostLive from "../../provider/ProviderHostLive.ts";
import * as ProviderInstallationGate from "../../provider/ProviderInstallationGate.ts";
import * as ClaudeProjectTrust from "../../provider/ClaudeProjectTrust.ts";
import { makeProviderInstanceRegistry } from "../../provider/ProviderInstanceRegistry.ts";
import * as ProviderOrchestrationAdapterInfrastructure from "../../provider/ProviderOrchestrationAdapterInfrastructure.ts";
import * as ResetCreditCoordinator from "../../provider/resetCreditCoordinator.ts";
import * as ServerSettings from "../../serverSettings.ts";
import * as Notifications from "../notifications/Notifications.ts";
import * as SlackChannel from "../messaging/slack.ts";
import * as TelegramChannel from "../messaging/telegram.ts";
import * as AuthSessions from "../../persistence/AuthSessions.ts";
import * as WebPush from "../webPush/WebPush.ts";
import { generateVapidKeys } from "../webPush/encryption.ts";
import * as ThreadManagementService from "../../orchestration-v2/ThreadManagementService.ts";
import { ServerSecretStore as ForkSecretStore } from "../secrets/EncryptedSecretStore.ts";
import * as CheckScripts from "../checkScripts/CheckScripts.ts";
import * as EventTriggers from "../eventTriggers/EventTriggers.ts";
import * as ScheduledTaskService from "../../scheduledTasks/ScheduledTaskService.ts";
import {
  layerTest as layerCheckScriptsTest,
  makeFakeRunner,
} from "../checkScripts/checkScripts.testkit.ts";
import { Knowledge } from "../knowledge/Knowledge.ts";
import { layerKnowledgeTest } from "../knowledge/knowledge.testkit.ts";
import * as MemoryStore from "../memory/MemoryStore.ts";
import { asAgentIn, layerMemoryToolsTest, threads } from "../memory/memory.testkit.ts";
import * as TurnContext from "../memory/TurnContext.ts";
import * as ProviderRegistry from "../../provider/ProviderRegistry.ts";
import * as TextGenerators from "../../textGeneration/TextGenerators.ts";
import * as BackgroundModels from "../backgroundModels/BackgroundModels.ts";
import * as Decisions from "../decisions/Decisions.ts";
import { generators, LOCAL_GENERATOR } from "../decisions/decisions.testkit.ts";
import { narrower } from "../decisions/points/memoryNarrowing.ts";
import { annotateApproval } from "../decisions/points/riskAnnotation.ts";
import { decideWake } from "../decisions/points/wakeSuppression.ts";
import * as Lessons from "../lessons/Lessons.ts";
import * as LessonsTestkit from "../lessons/lessons.testkit.ts";
import * as SkillProposals from "../skillProposals/SkillProposals.ts";
import * as SkillProposalsTestkit from "../skillProposals/skillProposals.testkit.ts";
import * as UsageAlerts from "../usageAlerts/UsageAlerts.ts";
import { claudeAtPercent, layerUsageAlertsTest } from "../usageAlerts/usageAlerts.testkit.ts";
import { AgentScope } from "@t3tools/shared/AgentScope";
import { ContainerSandbox } from "../sandbox/ContainerSandbox.ts";
import { layerSandbox, makeHost, makeWorkspace, THREAD } from "../sandbox/sandbox.testkit.ts";
import * as Heartbeat from "../monitoring/Heartbeat.ts";
import { layerHeartbeatTest } from "../monitoring/monitoring.testkit.ts";
import * as LanFallback from "../lanFallback/LanFallback.ts";
import { layerLatexTest } from "../latex/latex.testkit.ts";
import { compilerArgs } from "../latex/latexCommand.ts";
import { LatexCompiler } from "../latex/LatexCompiler.ts";
import { LocalEngineManager } from "../localEngines/LocalEngineManager.ts";
import { makeWorld as makeEngineWorld } from "../localEngines/localEngines.testkit.ts";
import { layerLanFallbackTest } from "../lanFallback/lanFallback.testkit.ts";
import * as WorktreeAutoArchive from "../worktreeHygiene/autoArchive.testkit.ts";
import * as CloudflareAccess from "../cloudflareAccess/CloudflareAccess.ts";

vi.mock("@anthropic-ai/claude-agent-sdk", { spy: true });

// Mirrors "Network calls CMDeck makes" in docs/user/telemetry.md; change both together.
const ALLOWED_URL_PREFIXES = [
  "https://raw.githubusercontent.com/Tehcnological/cmdeck/",
  "https://registry.npmjs.org/",
  "https://raw.githubusercontent.com/BerriAI/litellm/",
  "https://api.github.com/repos/BerriAI/litellm/",
  "https://api.anthropic.com/api/oauth/usage",
  "https://github.com/Tehcnological/cmdeck/",
  "https://api.github.com/repos/Tehcnological/cmdeck/",
];
const isAllowed = (url: string) => ALLOWED_URL_PREFIXES.some((prefix) => url.startsWith(prefix));

const TEST_EPOCH = DateTime.makeUnsafe("1970-01-01T00:00:00.000Z");

const layerBackgroundPolicyAlwaysRun = Layer.mock(BackgroundPolicy.BackgroundPolicy)({
  reportClientActivity: () => Effect.void,
  removeRpcClient: () => Effect.void,
  snapshot: Effect.succeed({
    hostPower: {
      source: "unknown",
      idle: "unknown",
      idleSeconds: null,
      locked: "unknown",
      suspended: false,
      onBattery: "unknown",
      lowPowerMode: "unknown",
      thermalState: "unknown",
      stale: true,
      updatedAt: TEST_EPOCH,
    },
    leases: [],
    activeForegroundLeaseCount: 0,
    activeScopeKeys: [],
    shouldRunOpportunisticWork: true,
    updatedAt: TEST_EPOCH,
  }),
  shouldRunScopeWork: () => Effect.succeed(true),
  shouldRunOpportunisticWork: Effect.succeed(true),
});

// Every CLI call answers like an installed Claude Code, so no real binary runs.
const fakeClaudeCli = (commandLines: Array<string>) =>
  ChildProcessSpawner.make((command) => {
    if (ChildProcess.isStandardCommand(command))
      commandLines.push([command.command, ...command.args].join(" "));
    return Effect.succeed(
      ChildProcessSpawner.makeHandle({
        pid: ChildProcessSpawner.ProcessId(1),
        exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(0)),
        exitStatus: Effect.succeed({ _tag: "Exited", code: ChildProcessSpawner.ExitCode(0) }),
        isRunning: Effect.succeed(false),
        kill: () => Effect.void,
        unref: Effect.succeed(Effect.void),
        stdin: Sink.drain,
        stdout: Stream.encodeText(Stream.make("2.1.300 (Claude Code)\n")),
        stderr: Stream.empty,
        all: Stream.empty,
        getInputFd: () => Sink.drain,
        getOutputFd: () => Stream.empty,
      }),
    );
  });

// Claude's npm installs look up new versions with `npm outdated`; Windows runs a quoted npm.cmd line.
const isNpm = (commandLine: string) => /(^|[\\/"])npm(\.cmd)?\^?"?(\s|$)/i.test(commandLine);

const layerServer = (
  settings: Parameters<typeof ServerSettings.layerTest>[0],
  requests: Array<string>,
) => {
  const recordingHttpClient = Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make((request) => {
      requests.push(request.url);
      return Effect.succeed(
        HttpClientResponse.fromWeb(request, Response.json({ version: "2.1.300" })),
      );
    }),
  );
  const deps = ServerConfig.layerTest(process.cwd(), { prefix: "egress-privacy-test" }).pipe(
    Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
    Layer.provideMerge(Layer.mock(ServerSecretStore.ServerSecretStore)({})),
    Layer.provideMerge(Layer.mock(SecretResolver.SecretResolver)({})),
    Layer.provideMerge(
      Layer.succeed(ServerEnvironment.ServerEnvironmentIdentity, {
        getEnvironmentId: Effect.succeed(
          EnvironmentId.make("00000000-0000-4000-8000-000000000001"),
        ),
      }),
    ),
    Layer.provideMerge(layerBackgroundPolicyAlwaysRun),
    Layer.provideMerge(recordingHttpClient),
    Layer.provideMerge(ServerSettings.layerTest(settings)),
    Layer.provideMerge(
      Layer.succeed(
        ProviderEventLoggers.ProviderEventLoggers,
        ProviderEventLoggers.NoOpProviderEventLoggers,
      ),
    ),
    Layer.provideMerge(ProviderLatestVersions.layer),
    Layer.provideMerge(McpProviderSessions.layer),
    Layer.provideMerge(
      Layer.merge(ProviderInstallationGate.layer, ClaudeProjectTrust.layerTrusted),
    ),
    Layer.provideMerge(ResetCreditCoordinator.layerTest),
  );
  return ProviderOrchestrationAdapterInfrastructure.layer.pipe(
    Layer.provide(SqlitePersistence.layerMemory),
    Layer.provideMerge(PortScanner.layerTest),
    Layer.provideMerge(ProviderHostLive.layer),
    // The real manifest service, so its fetch goes through the recording client.
    Layer.provideMerge(ModelManifest.layerModelCatalog),
    Layer.provideMerge(ModelManifest.layer),
    Layer.provideMerge(deps),
  );
};

/** Runs a signed-in Claude subscription instance through a status check and one periodic check. */
const runClaudeInstance = (input: {
  readonly settings: Parameters<typeof ServerSettings.layerTest>[0];
  readonly claude: Partial<ClaudeSettings>;
  readonly environment?: ReadonlyArray<{ name: string; value: string; sensitive: boolean }>;
  /** Upstream asks before reading an agent's sign-in; unset is "not asked yet". */
  readonly usageAccess?: "allowed" | "denied" | undefined;
}) => {
  const requests: Array<string> = [];
  const commandLines: Array<string> = [];
  return Effect.gen(function* () {
    const fetchTrap = vi.spyOn(globalThis, "fetch").mockImplementation((url) => {
      requests.push(url instanceof Request ? url.url : String(url));
      return Promise.reject(new Error("egress test: unexpected fetch"));
    });
    const query = vi.spyOn(ClaudeSdk, "query").mockImplementation(
      () =>
        ({
          initializationResult: async () => ({
            commands: [{ name: "review", description: "", argumentHint: "" }],
            account: { email: "dev@example.com", subscriptionType: "pro", tokenSource: "oauth" },
          }),
          usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET: async () => ({
            rate_limits_available: true,
            rate_limits: { five_hour: { utilization: 12, resets_at: "2099-01-01T00:00:00Z" } },
          }),
        }) as ReturnType<typeof ClaudeSdk.query>,
    );
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        query.mockRestore();
        fetchTrap.mockRestore();
      }),
    );

    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const homePath = yield* fileSystem.makeTempDirectoryScoped({ prefix: "egress-claude-" });
    // A file login is what lets the reset-credit check reach api.anthropic.com.
    yield* fileSystem.writeFileString(
      path.join(homePath, ".credentials.json"),
      JSON.stringify({ claudeAiOauth: { accessToken: "test-token" } }),
    );

    // An npm install, so the update check asks the npm registry; the fake spawner runs it.
    const binaryPath = path.join(homePath, "lib/node_modules/@anthropic-ai/claude-code/cli.js");
    yield* fileSystem.makeDirectory(path.dirname(binaryPath), { recursive: true });
    yield* fileSystem.writeFileString(binaryPath, "");
    // The instance's own npm, so the lookup does not depend on the host having one.
    const npmDir = path.join(homePath, "npm-bin");
    yield* fileSystem.makeDirectory(npmDir);
    for (const name of ["npm", "npm.cmd"]) {
      yield* fileSystem.writeFileString(path.join(npmDir, name), "");
      yield* fileSystem.chmod(path.join(npmDir, name), 0o755);
    }

    const instanceId = ProviderInstanceId.make("claude_egress");
    const { registry } = yield* makeProviderInstanceRegistry<ClaudeDriverEnv>({
      drivers: [ClaudeDriver],
      configMap: {
        [instanceId]: {
          driver: ProviderDriverKind.make("claudeAgent"),
          enabled: true,
          ...("usageAccess" in input ? {} : { usageAccess: "allowed" as const }),
          ...(input.usageAccess === undefined ? {} : { usageAccess: input.usageAccess }),
          environment: [
            { name: "PATH", value: npmDir, sensitive: false },
            ...(input.environment ?? []),
          ],
          config: {
            ...ClaudeDriver.defaultConfig(),
            enabled: true,
            binaryPath,
            homePath,
            ...input.claude,
          },
        },
      },
    });
    const claude = (yield* registry.getInstance(instanceId))!;
    // Subscribe before each trigger; version enrichment publishes after the check returns.
    const nextEnrichedSnapshot = Stream.toPull(
      claude.snapshot.streamChanges.pipe(
        Stream.filter((snapshot: ServerProvider) => snapshot.versionAdvisory !== undefined),
      ),
    );

    const afterCheck = yield* nextEnrichedSnapshot;
    const checked = yield* claude.snapshot.refresh;
    expect(checked).toMatchObject({ status: "ready" });
    // A refresh can return the enriched snapshot itself, published before it returned.
    if (checked.versionAdvisory === undefined) yield* afterCheck;

    const afterPeriodicCheck = yield* nextEnrichedSnapshot;
    // One provider health interval, which also passes the failed manifest fetch's retry window.
    yield* TestClock.adjust("5 minutes");
    yield* afterPeriodicCheck;
    // Waits out a background manifest fetch; with update checks off it must not fetch either.
    yield* (yield* ModelManifest.ModelManifest).refresh;

    return { requests, npmLookups: commandLines.filter(isNpm).length };
  }).pipe(
    Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, fakeClaudeCli(commandLines)),
    Effect.scoped,
    Effect.provide(layerServer(input.settings, requests)),
  );
};

// macOS keeps the Claude login in the keychain, so the reset-credit request never forms there.
describe.skipIf(HostProcess.Platform.defaultValue() === "darwin")("server egress", () => {
  it.effect("a default Claude subscription instance calls only documented hosts", () =>
    Effect.gen(function* () {
      const { requests, npmLookups } = yield* runClaudeInstance({ settings: {}, claude: {} });
      expect(requests.filter((url) => !isAllowed(url))).toEqual([]);
      // Proves the harness reaches each gated call, so the switch-off tests are not vacuous.
      expect(requests).toEqual(
        expect.arrayContaining([
          "https://api.anthropic.com/api/oauth/usage",
          "https://raw.githubusercontent.com/Tehcnological/cmdeck/main/apps/server/src/provider/model-manifest.json",
        ]),
      );
      expect(npmLookups).toBeGreaterThan(0);
    }),
  );

  it.effect("reads no Claude sign-in for reset credits until usage access is allowed", () =>
    Effect.gen(function* () {
      for (const usageAccess of [undefined, "denied"] as const) {
        const { requests } = yield* runClaudeInstance({ settings: {}, claude: {}, usageAccess });
        expect(requests, String(usageAccess)).not.toContain(
          "https://api.anthropic.com/api/oauth/usage",
        );
      }
    }),
  );

  it.effect("a Bedrock instance leaves AWS to Claude Code and calls no AWS host itself", () =>
    Effect.gen(function* () {
      const { requests } = yield* runClaudeInstance({
        settings: {},
        claude: {},
        environment: [
          { name: "CLAUDE_CODE_USE_BEDROCK", value: "1", sensitive: false },
          { name: "AWS_PROFILE", value: "bedrock-dev", sensitive: false },
          { name: "AWS_REGION", value: "us-west-2", sensitive: false },
        ],
      });
      expect(requests.filter((url) => !isAllowed(url))).toEqual([]);
    }),
  );

  it.effect("makes no request and no npm lookup once its privacy switches are off", () =>
    Effect.gen(function* () {
      const run = yield* runClaudeInstance({
        settings: { enableProviderUpdateChecks: false },
        claude: { resetCreditsCheck: false },
      });
      expect(run).toEqual({ requests: [], npmLookups: 0 });
    }),
  );

  it.effect("turning off reset credits alone stops the api.anthropic.com request", () =>
    Effect.gen(function* () {
      const { requests } = yield* runClaudeInstance({
        settings: {},
        claude: { resetCreditsCheck: false },
      });
      expect(requests.filter((url) => url.startsWith("https://api.anthropic.com/"))).toEqual([]);
      expect(requests.filter((url) => !isAllowed(url))).toEqual([]);
    }),
  );

  it.effect("turning off provider update checks alone stops the manifest and npm lookups", () =>
    Effect.gen(function* () {
      const { requests, npmLookups } = yield* runClaudeInstance({
        settings: { enableProviderUpdateChecks: false },
        claude: {},
      });
      expect(requests.filter((url) => !url.startsWith("https://api.anthropic.com/"))).toEqual([]);
      expect(npmLookups).toBe(0);
    }),
  );

  // usagePriceDownload: false is covered by "never downloads prices when usagePriceDownload is off"
  // in apps/server/src/usage/UsageService.test.ts.
});

it.effect(
  "Antigravity limits run no `agy usage` and copy no sign-in until usage access is allowed",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const profileDirectory = path.join(
        yield* fs.makeTempDirectoryScoped({ prefix: "egress-agy-" }),
        "profile",
      );
      yield* fs.makeDirectory(path.join(profileDirectory, "antigravity-acp"), { recursive: true });
      yield* fs.writeFileString(
        path.join(profileDirectory, "antigravity-acp", "antigravity-oauth-token"),
        "instance-token",
      );
      // Older builds kept a sign-in copy here; current reads copy into a private temp home.
      const oldCopy = path.join(
        profileDirectory,
        "usage-home",
        ".gemini",
        "antigravity-cli",
        "antigravity-oauth-token",
      );
      const commandLines: Array<string> = [];
      const usage = yield* makeAntigravityUsageProbe({
        profileDirectory,
        authMethod: "oauth-personal",
        environment: {},
        executable: Effect.succeed({ executablePath: "agy", version: "1.5.22" }),
      }).pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, fakeClaudeCli(commandLines)),
      );
      const usageLine = /^agy --log-file (.+) usage --json$/;
      const privateCopy = (commandLine: string | undefined) =>
        path.join(
          path.dirname(usageLine.exec(commandLine ?? "")?.[1] ?? ""),
          ".gemini",
          "antigravity-cli",
          "antigravity-oauth-token",
        );

      const held = yield* withUsageAccess(Effect.succeed(false), usage.probe);
      expect(held.needsUsageAccess).toBe(true);
      expect(commandLines).toEqual([]);

      // Proves the gate is what held it: once allowed, the same read runs `agy usage`.
      yield* withUsageAccess(Effect.succeed(true), usage.probe);
      expect(commandLines).toHaveLength(1);
      expect(commandLines[0]).toMatch(usageLine);
      expect(yield* fs.exists(privateCopy(commandLines[0]))).toBe(false);

      // Taking access back removes a sign-in copy left by an older build.
      yield* fs.makeDirectory(path.dirname(oldCopy), { recursive: true });
      yield* fs.writeFileString(oldCopy, "instance-token");
      expect(
        (yield* withAntigravityUsageAccess(Effect.succeed(false), usage)).needsUsageAccess,
      ).toBe(true);
      expect(yield* fs.exists(oldCopy)).toBe(false);

      // Taken back while a read runs: its result is dropped and the copy it made goes too.
      let checks = 0;
      const revokedMidRead = Effect.sync(() => ++checks === 1);
      expect((yield* withAntigravityUsageAccess(revokedMidRead, usage)).needsUsageAccess).toBe(
        true,
      );
      expect(commandLines).toHaveLength(2);
      expect(commandLines[1]).toMatch(usageLine);
      expect(yield* fs.exists(privateCopy(commandLines[1]))).toBe(false);
    }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);

it.effect("notifications start no milestone subscription or timer without an enabled channel", () =>
  Effect.gen(function* () {
    let subscriptions = 0;
    const hub = Layer.mock(MilestoneHub.MilestoneHub)({
      subscribe: () =>
        Effect.sync(() => {
          subscriptions += 1;
          return Stream.never;
        }),
    });
    const channel: Notifications.NotificationChannelDriver = {
      kind: "test",
      send: () => Effect.void,
    };
    yield* Effect.gen(function* () {
      const notifications = yield* Notifications.Notifications;
      yield* notifications.alert({ title: "Alert", body: "with no channel" });
      const channelId = yield* notifications.addChannel({
        kind: "test",
        name: "Off",
        enabled: false,
      });
      yield* TestClock.adjust("1 day");
      expect(subscriptions).toBe(0);

      yield* notifications.setChannelEnabled({ channelId, enabled: true });
      expect(subscriptions).toBe(1);
      // Disabling stops the worker, so enabling again subscribes afresh.
      yield* notifications.setChannelEnabled({ channelId, enabled: false });
      yield* notifications.setChannelEnabled({ channelId, enabled: true });
      expect(subscriptions).toBe(2);
    }).pipe(
      Effect.provide(
        Notifications.layerWithDrivers([channel]).pipe(
          Layer.provideMerge(hub),
          Layer.provideMerge(SqlitePersistence.layerMemory),
          Layer.provideMerge(NodeCrypto.layer),
        ),
      ),
    );
  }),
);
it.effect("Telegram calls api.telegram.org only while its channel is on, and stops at once", () =>
  Effect.gen(function* () {
    const hosts: Array<string> = [];
    let aborted = 0;
    const polling = yield* Deferred.make<void>();
    // A long poll that never answers, as getUpdates does while no message arrives.
    const recording = HttpClient.make((request) =>
      Effect.sync(() => hosts.push(new URL(request.url).host)).pipe(
        Effect.andThen(Deferred.succeed(polling, undefined)),
        Effect.andThen(Effect.never),
        Effect.onInterrupt(() => Effect.sync(() => void (aborted += 1))),
      ),
    );
    yield* Effect.gen(function* () {
      const notifications = yield* Notifications.Notifications;
      const channelId = yield* notifications.addChannel({
        kind: "telegram",
        name: "Off",
        enabled: false,
        config: { allowedUserIds: ["42"] },
        secretRef: "telegram-token",
      });
      yield* TestClock.adjust("1 day");
      expect(hosts).toEqual([]);

      yield* notifications.setChannelEnabled({ channelId, enabled: true });
      yield* Deferred.await(polling);
      expect(hosts).toEqual(["api.telegram.org"]);
      yield* notifications.setChannelEnabled({ channelId, enabled: false });
      expect(aborted).toBe(1);
      yield* TestClock.adjust("1 day");
      expect(hosts).toEqual(["api.telegram.org"]);
    }).pipe(
      Effect.provide(
        Layer.unwrap(
          TelegramChannel.driver.pipe(
            Effect.map((driver) => Notifications.layerWithDrivers([driver])),
          ),
        ).pipe(
          Layer.provideMerge(Layer.succeed(HttpClient.HttpClient, recording)),
          Layer.provideMerge(Layer.mock(ThreadManagementService.ThreadManagementService)({})),
          Layer.provideMerge(
            Layer.mock(ForkSecretStore)({
              get: () => Effect.succeedSome(new TextEncoder().encode("1:token")),
            }),
          ),
          Layer.provideMerge(MilestoneHub.layer),
          Layer.provideMerge(SqlitePersistence.layerMemory),
          Layer.provideMerge(NodeCrypto.layer),
        ),
      ),
    );
  }),
);
it.effect("Slack calls slack.com only while its channel is on, and stops at once", () =>
  Effect.gen(function* () {
    const hosts: Array<string> = [];
    let aborted = 0;
    const polling = yield* Deferred.make<void>();
    // A Web API call that never answers, so the socket is never reached.
    const recording = HttpClient.make((request) =>
      Effect.sync(() => hosts.push(new URL(request.url).host)).pipe(
        Effect.andThen(Deferred.succeed(polling, undefined)),
        Effect.andThen(Effect.never),
        Effect.onInterrupt(() => Effect.sync(() => void (aborted += 1))),
      ),
    );
    yield* Effect.gen(function* () {
      const notifications = yield* Notifications.Notifications;
      const channelId = yield* notifications.addChannel({
        kind: "slack",
        name: "Off",
        enabled: false,
        config: { allowedUserIds: ["U042"] },
        secretRef: "slack-tokens",
      });
      yield* TestClock.adjust("1 day");
      expect(hosts).toEqual([]);

      yield* notifications.setChannelEnabled({ channelId, enabled: true });
      yield* Deferred.await(polling);
      expect(hosts).toEqual(["slack.com"]);
      yield* notifications.setChannelEnabled({ channelId, enabled: false });
      expect(aborted).toBe(1);
      yield* TestClock.adjust("1 day");
      expect(hosts).toEqual(["slack.com"]);
    }).pipe(
      Effect.provide(
        Layer.unwrap(
          SlackChannel.driver.pipe(
            Effect.map((driver) => Notifications.layerWithDrivers([driver])),
          ),
        ).pipe(
          Layer.provideMerge(Layer.succeed(HttpClient.HttpClient, recording)),
          Layer.provideMerge(Layer.mock(ThreadManagementService.ThreadManagementService)({})),
          Layer.provideMerge(
            Layer.mock(ForkSecretStore)({
              get: () => Effect.succeedSome(new TextEncoder().encode("xapp-1\nxoxb-1")),
            }),
          ),
          Layer.provideMerge(MilestoneHub.layer),
          Layer.provideMerge(SqlitePersistence.layerMemory),
          Layer.provideMerge(NodeCrypto.layer),
        ),
      ),
    );
  }),
);
it.effect(
  "Web Push, off, makes no keys and sends nothing; on, it reaches only a device's push service",
  () =>
    Effect.gen(function* () {
      const hosts: Array<string> = [];
      const stored = new Map<string, Uint8Array>();
      const pushed = yield* Deferred.make<void>();
      const recording = HttpClient.make((request) =>
        Effect.sync(() => hosts.push(new URL(request.url).host)).pipe(
          Effect.andThen(Deferred.succeed(pushed, undefined)),
          Effect.as(HttpClientResponse.fromWeb(request, new Response(null, { status: 201 }))),
        ),
      );
      yield* Effect.gen(function* () {
        const webPush = yield* WebPush.WebPush;
        const notifications = yield* Notifications.Notifications;
        const sessions = yield* AuthSessions.AuthSessionRepository;
        yield* sessions.create({
          sessionId: AuthSessionId.make("phone"),
          subject: "browser",
          scopes: [],
          method: "browser-session-cookie",
          client: {
            label: null,
            ipAddress: null,
            userAgent: null,
            deviceType: "mobile",
            os: null,
            browser: null,
          },
          issuedAt: TEST_EPOCH,
          expiresAt: DateTime.makeUnsafe("2100-01-01T00:00:00.000Z"),
        });
        const device = {
          endpoint: "https://fcm.googleapis.com/fcm/send/phone",
          keys: { p256dh: generateVapidKeys().publicKey, auth: "BTBZMqHH6r4Tts7J_aSIgg" },
        };
        const alert = (id: string) =>
          notifications.alert({ id, title: "Needs input", body: "x", threadId: "thread-1" });

        expect(yield* webPush.subscribe("phone", device)).toBe(false);
        yield* alert("off");
        yield* TestClock.adjust("1 day");
        expect(hosts).toEqual([]);
        expect(stored.size).toBe(0);

        yield* webPush.setEnabled(true);
        yield* alert("no-device");
        yield* TestClock.adjust("1 day");
        expect(hosts).toEqual([]);

        expect(yield* webPush.subscribe("phone", device)).toBe(true);
        yield* alert("on");
        yield* Deferred.await(pushed);
        expect(hosts).toEqual(["fcm.googleapis.com"]);

        yield* webPush.setEnabled(false);
        yield* alert("off-again");
        yield* TestClock.adjust("1 day");
        expect(hosts).toEqual(["fcm.googleapis.com"]);
      }).pipe(
        Effect.provide(
          WebPush.layer.pipe(
            Layer.provideMerge(
              Layer.unwrap(
                WebPush.driver.pipe(
                  Effect.map((driver) => Notifications.layerWithDrivers([driver])),
                ),
              ),
            ),
            Layer.provideMerge(AuthSessions.layer),
            Layer.provideMerge(Layer.succeed(HttpClient.HttpClient, recording)),
            Layer.provideMerge(layerBackgroundPolicyAlwaysRun),
            Layer.provideMerge(
              Layer.mock(ForkSecretStore)({
                get: (name) => Effect.sync(() => Option.fromUndefinedOr(stored.get(name))),
                set: (name, value) => Effect.sync(() => void stored.set(name, value)),
              }),
            ),
            Layer.provideMerge(MilestoneHub.layer),
            Layer.provideMerge(SqlitePersistence.layerMemory),
            Layer.provideMerge(NodeCrypto.layer),
          ),
        ),
      );
    }),
);
it.effect("usage alerts raise nothing and keep no state without an enabled channel", () =>
  Effect.gen(function* () {
    const providers = yield* Ref.make<ReadonlyArray<ServerProvider>>([claudeAtPercent(99)]);
    let sends = 0;
    const channel: Notifications.NotificationChannelDriver = {
      kind: "test",
      send: () => Effect.sync(() => void (sends += 1)),
    };
    yield* Effect.gen(function* () {
      const notifications = yield* Notifications.Notifications;
      const sql = yield* SqlClient.SqlClient;
      yield* notifications.addChannel({ kind: "test", name: "Off", enabled: false });
      expect(yield* (yield* UsageAlerts.UsageAlerts).check).toBe(0);
      const rows = yield* sql<{
        readonly n: number;
      }>`SELECT COUNT(*) AS n FROM usage_alert_windows`;
      expect(rows[0]?.n).toBe(0);
      expect(sends).toBe(0);
    }).pipe(Effect.provide(layerUsageAlertsTest({ providers, drivers: [channel] })));
  }),
);
describe("memory", () => {
  it.layer(layerMemoryToolsTest({ memoryEnabled: false }))((it) => {
    it.effect("disabled means inert: no injection, no turn records, and its tools refuse", () =>
      Effect.gen(function* () {
        const store = yield* MemoryStore.MemoryStore;
        const turnContext = yield* TurnContext.TurnContext;
        const sql = yield* SqlClient.SqlClient;
        yield* store.remember({
          context: yield* store.threadContext(threads.main),
          scope: "global",
          kind: "rule",
          content: "Use pnpm, not npm",
          actor: "user",
        });

        const { text: block } = yield* turnContext.contribute({
          thread: threads.main,
          runId: RunId.make("run-memory-off"),
          message: { text: "Use pnpm?", createdBy: "user" },
          inject: true,
        });
        expect(block).toBe("");
        expect(yield* sql`SELECT run_id FROM memory_injections`).toEqual([]);
        for (const [name, args] of [
          ["memory_search", { query: "pnpm" }],
          ["memory_remember", { content: "Never saved" }],
          ["memory_forget", { id: "any" }],
          ["memory_mode", { mode: "temporary" }],
          ["memory_forget_thread", {}],
        ] as const) {
          const result = yield* McpServer.McpServer.pipe(
            Effect.flatMap((server) => server.callTool({ name, arguments: args })),
            asAgentIn(),
          );
          expect(result.isError).toBe(true);
          expect(JSON.stringify(result.content)).toContain("Memory is off");
        }
      }),
    );
  });
});

it.effect("a scheduled task without a check script starts no process", () =>
  Effect.gen(function* () {
    const fake = yield* makeFakeRunner;
    yield* Effect.gen(function* () {
      const checks = yield* CheckScripts.CheckScripts;
      const gated = yield* checks.gate({
        task: {
          id: "scheduled-task:none" as never,
          createdAt: "2026-11-02T08:00:00.000Z",
          projectId: "project:test" as never,
          title: "No check",
          lastRunAt: null,
          lastRunStatus: "never",
        },
        prompt: "Run as usual.",
        trigger: "scheduled",
      });
      expect(gated).toBeNull();
      expect(yield* Ref.get(fake.calls)).toEqual([]);
    }).pipe(
      Effect.provide(
        layerCheckScriptsTest(fake.runner).pipe(Layer.provideMerge(SqlitePersistence.layerMemory)),
      ),
    );
  }),
);

it.effect("event triggers with no event task run nothing when a milestone happens", () =>
  Effect.gen(function* () {
    let runs = 0;
    const scheduler = Layer.mock(ScheduledTaskService.ScheduledTaskService)({
      runNow: () =>
        Effect.sync(() => {
          runs += 1;
          return { threadId: null } as never;
        }),
    });
    yield* Effect.gen(function* () {
      const triggers = yield* EventTriggers.EventTriggers;
      const hub = yield* MilestoneHub.MilestoneHub;
      const event = {
        id: "settled:1",
        occurredAt: "2026-11-28T10:00:00.000Z",
        projectId: "project:test",
        threadId: "thread:1",
        parentThreadId: null,
        actor: { type: "agent" },
        isSubagentChild: false,
        type: "thread.run_settled",
        runId: "run:1",
        outcome: "failed",
      } as never;
      yield* hub.publish(event);
      expect(yield* triggers.handle(event)).toEqual([]);
      yield* TestClock.adjust("1 hour");
      expect(runs).toBe(0);
    }).pipe(
      Effect.provide(
        EventTriggers.layer.pipe(
          Layer.provideMerge(scheduler),
          Layer.provide(Layer.mock(ThreadManagementService.ThreadManagementService)({})),
          Layer.provideMerge(MilestoneHub.layer),
          Layer.provideMerge(SqlitePersistence.layerMemory),
        ),
      ),
    );
  }),
);

describe("memory embeddings", () => {
  const requests: Array<string> = [];
  const recording = HttpClient.make((request) => {
    requests.push(request.url);
    return Effect.succeed(HttpClientResponse.fromWeb(request, Response.json({ data: [] })));
  });
  it.layer(layerMemoryToolsTest({ memoryEnabled: true, embedder: recording }))((it) => {
    it.effect("with no embedder chosen, search and turn context stay on keywords offline", () =>
      Effect.gen(function* () {
        const store = yield* MemoryStore.MemoryStore;
        const turnContext = yield* TurnContext.TurnContext;
        yield* store.remember({
          context: yield* store.threadContext(threads.main),
          scope: "global",
          kind: "fact",
          content: "Use pnpm, not npm",
          actor: "user",
        });
        const { text: block } = yield* turnContext.contribute({
          thread: threads.main,
          runId: RunId.make("run-memory-keywords"),
          message: { text: "Use pnpm?", createdBy: "user" },
          inject: true,
        });
        expect(block).toContain("Use pnpm, not npm");
        const result = yield* McpServer.McpServer.pipe(
          Effect.flatMap((server) =>
            server.callTool({ name: "memory_search", arguments: { query: "pnpm" } }),
          ),
          asAgentIn(),
        );
        expect(result.isError).toBe(false);
        expect(requests).toEqual([]);
      }),
    );
  });
});

/** A local HTTP server that records each request's path and body; closed with the scope. */
const listen = (answer: (response: NodeHttp.ServerResponse) => void) =>
  Effect.acquireRelease(
    Effect.callback<{
      readonly port: number;
      readonly bodies: Array<string>;
      readonly server: NodeHttp.Server;
    }>((resume) => {
      const bodies: Array<string> = [];
      const server = NodeHttp.createServer((request, response) => {
        let body = "";
        request.on("data", (chunk) => (body += chunk));
        request.on("end", () => {
          bodies.push(body);
          answer(response);
        });
      });
      server.listen(0, "127.0.0.1", () => {
        const address = server.address();
        resume(
          Effect.succeed({
            port: typeof address === "object" && address !== null ? address.port : 0,
            bodies,
            server,
          }),
        );
      });
    }),
    ({ server }) => Effect.callback<void>((resume) => void server.close(() => resume(Effect.void))),
  );

describe("memory embeddings through a redirecting embedder", () => {
  // The production client, so fetch's own redirect handling is what the test sees.
  const fetchClient = HttpClient.make((request) =>
    HttpClient.HttpClient.pipe(
      Effect.flatMap((client) => client.execute(request)),
      Effect.provide(FetchHttpClient.layer),
    ),
  );
  it.layer(layerMemoryToolsTest({ memoryEnabled: true, embedder: fetchClient }))((it) => {
    it.effect("refuses the redirect, so memory never reaches the other host", () =>
      Effect.gen(function* () {
        const elsewhere = yield* listen((response) =>
          response.writeHead(200, { "content-type": "application/json" }).end('{"data":[]}'),
        );
        const local = yield* listen((response) =>
          response
            .writeHead(307, { location: `http://127.0.0.1:${elsewhere.port}/v1/embeddings` })
            .end(),
        );
        const server = InferenceServerId.make("local");
        yield* (yield* ServerSettings.ServerSettingsService).updateSettings({
          inferenceServers: {
            [server]: { baseUrl: `http://127.0.0.1:${local.port}/v1`, apiKey: "", enabled: true },
          },
          cmdeck: { memoryEmbedder: { serverId: server, model: "nomic-embed" } },
        });
        const store = yield* MemoryStore.MemoryStore;
        const context = yield* store.threadContext(threads.main);
        yield* store.remember({
          context,
          scope: "global",
          kind: "fact",
          content: "Use pnpm, not npm",
          actor: "user",
        });
        const found = yield* store.search({ context, query: "pnpm please", limit: 5 });

        expect(found.map((item) => item.content)).toEqual(["Use pnpm, not npm"]);
        expect(local.bodies.join()).toContain("Use pnpm, not npm");
        expect(elsewhere.bodies).toEqual([]);
      }).pipe(Effect.scoped),
    );
  });
});

describe("decisions", () => {
  const layerDecisions = (
    requests: Array<string>,
    cmdeck: NonNullable<NonNullable<Parameters<typeof ServerSettings.layerTest>[0]>["cmdeck"]>,
  ) =>
    Decisions.layer.pipe(
      Layer.provideMerge(SqlitePersistence.layerMemory),
      Layer.provide(Layer.effect(TextGenerators.TextGenerators, TextGenerators.make)),
      // Tuning a local decision model may ask that same server which reasoning it allows.
      Layer.provide(Layer.effect(BackgroundModels.BackgroundModels, BackgroundModels.make)),
      Layer.provide(
        Layer.succeed(
          HttpClient.HttpClient,
          HttpClient.make((request) => {
            requests.push(request.url);
            return Effect.succeed(
              HttpClientResponse.fromWeb(
                request,
                Response.json({ choices: [{ message: { content: '{"answers": {}}' } }] }),
              ),
            );
          }),
        ),
      ),
      Layer.provide(Layer.mock(SecretResolver.SecretResolver)({})),
      Layer.provide(ServerSettings.layerTest({ textGenerators: generators, cmdeck })),
      Layer.provide(
        Layer.mock(ProviderRegistry.ProviderRegistry)({ getProviders: Effect.succeed([]) }),
      ),
    );

  const projectId = ProjectId.make("project-egress");
  const everyPoint = Effect.gen(function* () {
    yield* decideWake({
      projectId,
      instruction: "CI",
      evidence: "none",
      failing: false,
      ending: false,
    });
    yield* annotateApproval({ request: { projectId, command: "make" }, policy: "allow" });
    const narrow = yield* narrower;
    yield* narrow({
      projectId,
      text: "pnpm?",
      facts: [
        {
          id: "fact",
          scope: "global",
          kind: "fact",
          content: "Use pnpm",
          provenance: "user_explicit",
          status: "active",
          originThreadId: null,
          createdAt: "2026-11-27T00:00:00.000Z",
          updatedAt: "2026-11-27T00:00:00.000Z",
        },
      ],
    });
    yield* Decisions.routeScheduledTask(
      {
        projectId,
        modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt" },
        schedule: { type: "interval", everyMs: 3_600_000 },
      } as Parameters<typeof Decisions.routeScheduledTask>[0],
      "Summarize the open pull requests",
    );
  });
  const consentToEveryPoint = Effect.gen(function* () {
    const decisions = yield* Decisions.Decisions;
    for (const point of [
      "modelRouting",
      "memoryNarrowing",
      "wakeSuppression",
      "riskAnnotation",
    ] as const) {
      yield* decisions.setConsent({ point, projectId: null, source: "local" });
    }
  });
  const tierModels = {
    routingTierModels: { simple: { instanceId: ProviderInstanceId.make("codex"), model: "mini" } },
  };

  it.effect("with no model configured, no point makes a request even with consent", () => {
    const requests: Array<string> = [];
    return Effect.gen(function* () {
      yield* consentToEveryPoint;
      yield* everyPoint;
      expect(requests).toEqual([]);
    }).pipe(Effect.provide(layerDecisions(requests, tierModels)));
  });

  it.effect("with a model but no consent, no point makes a request", () => {
    const requests: Array<string> = [];
    return Effect.gen(function* () {
      yield* everyPoint;
      expect(requests).toEqual([]);
    }).pipe(
      Effect.provide(
        layerDecisions(requests, {
          ...tierModels,
          decisionModel: { instanceId: LOCAL_GENERATOR, model: "qwen3" },
        }),
      ),
    );
  });

  it.effect("once consented, only the configured local model is asked", () => {
    const requests: Array<string> = [];
    return Effect.gen(function* () {
      yield* consentToEveryPoint;
      yield* everyPoint;
      expect(requests.length).toBeGreaterThan(0);
      expect(requests.every((url) => url.startsWith("http://127.0.0.1:11434/"))).toBe(true);
    }).pipe(
      Effect.provide(
        layerDecisions(requests, {
          ...tierModels,
          decisionModel: { instanceId: LOCAL_GENERATOR, model: "qwen3" },
        }),
      ),
    );
  });
});

// With a local decision model every project is on by default, so no model is the inert state.
it.effect("lessons subscribe to nothing and call no model with no decision model set", () => {
  let subscriptions = 0;
  const hub = Layer.mock(MilestoneHub.MilestoneHub)({
    subscribe: () =>
      Effect.sync(() => {
        subscriptions += 1;
        return Stream.never;
      }),
  });
  const world = LessonsTestkit.makeWorld({ memoryEnabled: true, model: false, hub });
  const { project, thread } = LessonsTestkit;
  return Effect.gen(function* () {
    world.chat.messages = LessonsTestkit.correctionChat();
    const lessons = yield* Lessons.Lessons;
    yield* TestClock.adjust("1 day");
    expect(yield* lessons.consolidate(thread.id)).toBe(0);
    expect(subscriptions).toBe(0);
    expect(world.model.prompts).toEqual([]);

    yield* lessons.setProject({ projectId: project, source: "local" });
    yield* TestClock.adjust("1 millis");
    expect(subscriptions).toBe(1);
    // Opting the last project out stops the worker; opting in again subscribes afresh.
    yield* lessons.setProject({ projectId: project, source: null });
    yield* lessons.setProject({ projectId: project, source: "local" });
    yield* TestClock.adjust("1 millis");
    expect(subscriptions).toBe(2);
  }).pipe(Effect.provide(world.layer));
});

it.effect(
  "skill proposals subscribe to nothing and call no model with no decision model set",
  () => {
    let subscriptions = 0;
    const hub = Layer.mock(MilestoneHub.MilestoneHub)({
      subscribe: () =>
        Effect.sync(() => {
          subscriptions += 1;
          return Stream.never;
        }),
    });
    const world = SkillProposalsTestkit.makeWorld({ model: false });
    return Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const home = yield* fs.makeTempDirectoryScoped({ prefix: "egress-skills-home-" });
      yield* Effect.gen(function* () {
        const skills = yield* SkillProposals.SkillProposals;
        yield* TestClock.adjust("40 days");
        expect(yield* skills.propose(SkillProposalsTestkit.thread.id)).toBe(0);
        expect(subscriptions).toBe(0);
        expect(world.state.prompts).toEqual([]);
        // Nothing is written to a harness folder without an approval.
        expect(yield* fs.readDirectory(home)).toEqual([]);

        yield* skills.setProject({ projectId: SkillProposalsTestkit.project, source: "local" });
        yield* TestClock.adjust("1 millis");
        expect(subscriptions).toBe(1);
      }).pipe(Effect.provide(world.layer(home, hub)));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer));
  },
);

it.effect("LaTeX compile, with no compiler installed, starts no process and never downloads", () =>
  Effect.gen(function* () {
    const fake = yield* makeFakeRunner;
    yield* Effect.gen(function* () {
      const latex = yield* LatexCompiler;
      expect(yield* latex.status).toEqual({ compiler: null });
      const refused = yield* Effect.flip(latex.compile({ cwd: ".", relativePath: "main.tex" }));
      expect(refused.detail).toContain("No LaTeX compiler");
      expect(yield* Ref.get(fake.calls)).toEqual([]);
    }).pipe(Effect.provide(layerLatexTest(fake.runner, "")));
    // Tectonic fetches missing packages unless told not to; CMDeck always tells it.
    expect(compilerArgs("tectonic", "main.tex", "out")).toContain("--only-cached");
  }),
);

it.effect(
  "local engines, with the panel closed, start nothing, probe nothing and pull nothing",
  () =>
    Effect.gen(function* () {
      const world = yield* makeEngineWorld;
      yield* Effect.gen(function* () {
        yield* LocalEngineManager;
        yield* TestClock.adjust("1 hour");
        expect(world.spawned).toEqual([]);
        expect(world.requests).toEqual([]);
        // Opening the panel probes only the configured ports on loopback and starts no engine.
        yield* (yield* LocalEngineManager).list;
        expect(world.requests.every((url) => url.startsWith("http://127.0.0.1:"))).toBe(true);
        expect(
          world.spawned.every(
            (entry) => entry.args.includes("--version") || entry.args[0] === "version",
          ),
        ).toBe(true);
      }).pipe(Effect.provide(world.layer));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("the container sandbox, unused, runs no container CLI and waits on nothing", () =>
  Effect.gen(function* () {
    const host = yield* makeHost;
    const workspace = yield* makeWorkspace;
    let subscribed = false;
    yield* Effect.gen(function* () {
      const sandbox = yield* ContainerSandbox;
      yield* sandbox.whenInUse(Effect.sync(() => void (subscribed = true)));
      const launch = yield* (yield* AgentScope).wrap({
        command: "claude",
        args: [],
        name: "claude",
        threadId: THREAD,
        env: { T3CODE_THREAD_ID: THREAD },
      });
      yield* sandbox.removeThread(THREAD);
      // Opening Settings reads the status without probing Docker.
      expect((yield* sandbox.status({})).ready).toBe(false);
      expect(launch.command).toBe("claude");
      expect(host.calls).toEqual([]);
      expect(subscribed).toBe(false);
    }).pipe(Effect.provide(layerSandbox({ workspace, host, recipe: { image: "" } })));
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

describe("upstream hosted app", () => {
  // The client, desktop and shared code this server serves or runs, minus shelved native mobile.
  const SHIPPED_SOURCES = [
    "apps/server/src",
    "apps/web/src",
    "apps/desktop/src",
    "packages/shared/src",
    "packages/client-runtime/src",
    "packages/contracts/src",
  ];
  const isRuntimeSource = (file: string) =>
    /\.tsx?$/.test(file) && !/\.test\.tsx?$|\/testkit\//.test(file);

  it.effect("no shipped code requests, redirects to or links app.t3.codes", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = path.resolve(
        path.dirname(yield* path.fromFileUrl(new URL(import.meta.url))),
        "../../../../..",
      );
      const mentions: string[] = [];
      for (const dir of SHIPPED_SOURCES) {
        for (const entry of yield* fs.readDirectory(path.join(root, dir), { recursive: true })) {
          const file = entry.replaceAll("\\", "/");
          if (!isRuntimeSource(file)) continue;
          const text = yield* fs.readFileString(path.join(root, dir, file));
          if (/app\.t3\.codes/i.test(text)) mentions.push(`${dir}/${file}`);
        }
      }
      // Only the read-only constant: links written for the hosted app open in CMDeck instead.
      expect(mentions).toEqual(["packages/shared/src/connectAuth.ts"]);
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});

it.effect("the knowledge library, with no embedder chosen, indexes and searches offline", () =>
  Effect.gen(function* () {
    const requests: Array<string> = [];
    const recording = HttpClient.make((request) => {
      requests.push(request.url);
      return Effect.succeed(HttpClientResponse.fromWeb(request, Response.json({ data: [] })));
    });
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-knowledge-egress-" });
    yield* fileSystem.makeDirectory(path.join(root, "docs"));
    yield* fileSystem.writeFileString(path.join(root, "docs", "runbook.md"), "Restart the worker.");
    yield* Effect.gen(function* () {
      const knowledge = yield* Knowledge;
      const projectId = threads.main.projectId;
      // No source: a search does nothing at all.
      expect(yield* knowledge.search({ projectId, query: "worker", limit: 5 })).toEqual([]);
      const source = yield* knowledge.addSource({
        projectId,
        kind: "folder",
        path: path.join(root, "docs"),
      });
      yield* knowledge.cancel(source.id);
      yield* knowledge.indexNow(source.id);
      const hits = yield* knowledge.search({ projectId, query: "worker", limit: 5 });
      expect(hits).toHaveLength(1);
      expect(requests).toEqual([]);
    }).pipe(Effect.provide(layerKnowledgeTest({ root, embedder: recording })));
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.effect(
  "the heartbeat contacts no one: off, or on with no probes and linked environments unchecked",
  () =>
    Effect.gen(function* () {
      for (const enabled of [false, true]) {
        const httpStatus = yield* Ref.make(200);
        const requests = yield* Ref.make<ReadonlyArray<string>>([]);
        const alerts = yield* Ref.make<ReadonlyArray<Notifications.AlertInput>>([]);
        // PeerLinks dies if asked, so passing proves no linked environment was contacted.
        yield* Effect.gen(function* () {
          const heartbeat = yield* Heartbeat.Heartbeat;
          expect((yield* heartbeat.check).enabled).toBe(enabled);
          yield* TestClock.adjust("5 minutes");
          expect(yield* Ref.get(requests)).toEqual([]);
          expect(yield* Ref.get(alerts)).toEqual([]);
        }).pipe(
          Effect.provide(
            layerHeartbeatTest({ heartbeat: { enabled }, httpStatus, requests, alerts }),
          ),
        );
      }
    }),
);

it.effect("LAN fallback, off, opens no listener, makes no certificate and advertises nothing", () =>
  Effect.gen(function* () {
    const enabled = yield* SubscriptionRef.make(false);
    const secrets = new Map<string, Uint8Array>();
    let interfaceReads = 0;
    yield* Effect.gen(function* () {
      const lan = yield* LanFallback.LanFallback;
      yield* TestClock.adjust("5 minutes");
      expect(yield* lan.endpoints).toEqual([]);
      expect(interfaceReads).toBe(0);
      expect(secrets.size).toBe(0);
    }).pipe(
      Effect.provide(
        layerLanFallbackTest({
          enabled,
          secrets,
          lan: {
            addresses: () => {
              interfaceReads += 1;
              return [];
            },
            acceptsPeer: () => false,
            primaryServer: () => undefined,
          },
        }),
      ),
    );
  }),
);

it.effect("Cloudflare Access checking, off, fetches no signing keys for tunnel requests", () =>
  Effect.gen(function* () {
    const requests: Array<string> = [];
    const recording = HttpClient.make((request) =>
      Effect.sync(() => {
        requests.push(request.url);
        return HttpClientResponse.fromWeb(request, Response.json({ keys: [] }));
      }),
    );
    yield* Effect.gen(function* () {
      const access = yield* CloudflareAccess.CloudflareAccess;
      expect(
        yield* access.admits({ host: "t3.example.com", path: "/ws", assertion: "x.y.z" }),
      ).toBe(true);
      expect(requests).toEqual([]);
    }).pipe(
      Effect.provide(
        CloudflareAccess.layer.pipe(
          Layer.provide(
            ServerSettings.layerTest({
              publicBaseUrl: "https://t3.example.com",
              cmdeck: {
                cloudflareAccess: {
                  teamDomain: "myteam.cloudflareaccess.com",
                  audience: "a".repeat(64),
                },
              },
            }),
          ),
          Layer.provide(Layer.succeed(HttpClient.HttpClient, recording)),
          Layer.provide(NodeCrypto.layerSignature),
        ),
      ),
    );
  }),
);

it.effect("worktree auto-archive, off, reads no thread and runs no Git on a merge", () =>
  Effect.gen(function* () {
    const { calls, onEvent } = WorktreeAutoArchive.harness({ enabled: false, keep: null });
    yield* onEvent(WorktreeAutoArchive.mergedEvent(WorktreeAutoArchive.recent));
    expect(calls).toEqual([]);
  }),
);
