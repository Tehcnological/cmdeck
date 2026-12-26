import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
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

import { UsageAlertsSection } from "./UsageAlertsSection";

const settings = { ...DEFAULT_CLIENT_SETTINGS, ...Schema.decodeSync(ServerSettings)({}) };
const rows = ["Usage alert thresholds in percent", "Usage history retention in days"];

it.each([true, false])(
  "gates every Usage row on settings:write, which the server asks for them (granted: %s)",
  async (granted) => {
    session.granted = new Set(granted ? [AuthSettingsWriteScope] : []);
    await using screen = await render(
      <UsageAlertsSection
        environmentId={EnvironmentId.make("usage-settings")}
        settings={settings}
      />,
      { router: "/settings/providers" },
    );

    const expectState = (locator: ReturnType<typeof screen.getByRole>) =>
      granted ? expect.element(locator).toBeEnabled() : expect.element(locator).toBeDisabled();
    await expectState(screen.getByRole("switch", { name: "Download model prices" }));
    for (const name of rows) await expectState(screen.getByRole("textbox", { name }));
  },
);
