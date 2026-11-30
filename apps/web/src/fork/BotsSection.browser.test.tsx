import { PrimaryConnectionTarget } from "@t3tools/client-runtime/connection";
import { EnvironmentId, ProjectId, ServerConfig } from "@t3tools/contracts";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../test/render";
import "../index.css";
import type { EnvironmentPresentation } from "../state/environments";
import type { Project } from "../types";

const environmentId = EnvironmentId.make("bots-settings");
const config = Schema.decodeSync(ServerConfig)({
  environment: {
    environmentId,
    label: "Desk",
    platform: { os: "linux", arch: "x64" },
    serverVersion: "1.0.0",
    orchestrationProtocolVersion: 2,
    capabilities: {},
  },
  auth: {
    policy: "loopback-browser",
    bootstrapMethods: ["one-time-token"],
    sessionMethods: ["browser-session-cookie"],
    sessionCookieName: "t3_session",
  },
  cwd: "/workspace/repo",
  keybindingsConfigPath: "/workspace/keybindings.json",
  keybindings: [],
  issues: [],
  providers: [],
  availableEditors: [],
  observability: {
    logsDirectoryPath: "/workspace/logs",
    localTracingEnabled: false,
    otlpTracesEnabled: false,
    otlpMetricsEnabled: false,
  },
  settings: {},
});
const environments: EnvironmentPresentation[] = [
  {
    environmentId,
    label: "Desk",
    displayUrl: "http://localhost:12345",
    relayManaged: false,
    entry: {
      target: new PrimaryConnectionTarget({
        environmentId,
        label: "Desk",
        httpBaseUrl: "http://localhost:12345",
        wsBaseUrl: "ws://localhost:12345/ws",
      }),
      profile: Option.none(),
      enabled: true,
    },
    connection: { phase: "connected", error: null, traceId: null },
    refusedRouteIds: [],
    serverConfig: config,
  },
];
const projects: Project[] = [
  {
    id: ProjectId.make("repo-project"),
    environmentId,
    title: "Repo",
    workspaceRoot: "/workspace/repo",
    repositoryIdentity: null,
    defaultModelSelection: null,
    scripts: [],
    createdAt: "2026-11-14T00:00:00.000Z",
    updatedAt: "2026-11-14T00:00:00.000Z",
  },
];

vi.mock(import("../state/environments"), async (original) => ({
  ...(await original()),
  useEnvironments: () => ({
    isReady: true,
    networkStatus: "online" as const,
    environments,
    presentationById: new Map(),
  }),
  usePrimaryEnvironmentId: () => environmentId,
  usePrimaryEnvironment: () => environments[0]!,
  readEnvironment: () => environments[0]!,
}));
vi.mock(import("../state/session"), async (original) => ({
  ...(await original()),
  useEnvironmentScope: () => true,
  useEnvironmentsWithScope: () => new Set([environmentId]),
}));
vi.mock(import("../state/entities"), async (original) => ({
  ...(await original()),
  useProjects: () => projects,
  useServerConfigs: () => new Map([[environmentId, config]]),
}));
vi.mock(import("./bots"), async (original) => {
  const actual = await original();
  const { AsyncResult, Atom } = await import("effect/reactivity");
  const noBots = Atom.make(AsyncResult.success([]));
  const allowed = Atom.make(true);
  return {
    ...actual,
    botList: (() => noBots) as never,
    createBot: { ...actual.createBot, permissionAtom: () => allowed } as never,
  };
});

import { SettingsPageContainer } from "../components/settings/settingsLayout";
import { SettingsScopeProvider } from "../components/settings/SettingsScopeContext";
import { BotsSection } from "./BotsSection";

it("closes the New bot form the command palette opened", async () => {
  await using screen = await render(
    <SettingsScopeProvider search={{}} onChange={() => {}}>
      <SettingsPageContainer>
        <BotsSection />
      </SettingsPageContainer>
    </SettingsScopeProvider>,
    { router: "/settings/threads#new-bot" },
  );

  const name = screen.getByRole("textbox", { name: "Bot name" });
  await expect.element(name).toBeVisible();
  await screen.getByRole("button", { name: "Cancel" }).click();
  await expect.element(name).not.toBeInTheDocument();
});
