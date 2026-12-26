import { AuthAccessWriteScope, AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ServerSettings } from "@t3tools/contracts/settings";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import * as Schema from "effect/Schema";
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../test/render";
import "../index.css";

const session = vi.hoisted(() => ({ granted: new Set<string>() }));
vi.mock(import("../state/session"), async (original) => ({
  ...(await original()),
  useEnvironmentScope: (_environmentId, scope) => session.granted.has(scope),
}));

import { AgentDisciplineSection } from "./AgentDisciplineSection";

const settings = { ...DEFAULT_CLIENT_SETTINGS, ...Schema.decodeSync(ServerSettings)({}) };

// Agents and MCP tokens can hold settings:write, so loosening these needs access management too.
it.each([
  { scopes: [AuthSettingsWriteScope], enabled: false },
  { scopes: [AuthSettingsWriteScope, AuthAccessWriteScope], enabled: true },
])("lets $scopes change agent discipline: $enabled", async ({ scopes, enabled }) => {
  session.granted = new Set(scopes);
  await using screen = await render(
    <AgentDisciplineSection environmentId={EnvironmentId.make("discipline")} settings={settings} />,
    { router: "/settings/providers" },
  );

  const toggle = screen.getByRole("switch", { name: "Agent discipline" });
  await (enabled ? expect.element(toggle).toBeEnabled() : expect.element(toggle).toBeDisabled());
});
