import { EnvironmentId, ServerSettings } from "@t3tools/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import * as Schema from "effect/Schema";
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../test/render";
import "../index.css";

vi.mock(import("../state/session"), async (original) => ({
  ...(await original()),
  useEnvironmentScope: () => true,
}));

import { UsageAlertsSection } from "./UsageAlertsSection";

const settings = { ...DEFAULT_CLIENT_SETTINGS, ...Schema.decodeSync(ServerSettings)({}) };

it("lets a session that may change settings edit the Usage rows the provider gate does not cover", async () => {
  await using screen = await render(
    <UsageAlertsSection
      environmentId={EnvironmentId.make("usage-settings")}
      settings={settings}
      readOnly
    />,
    { router: "/settings/providers" },
  );

  await expect.element(screen.getByRole("switch", { name: "Download model prices" })).toBeEnabled();
  await expect
    .element(screen.getByRole("textbox", { name: "Usage history retention in days" }))
    .toBeEnabled();
  await expect
    .element(screen.getByRole("textbox", { name: "Usage alert thresholds in percent" }))
    .toBeDisabled();
});
