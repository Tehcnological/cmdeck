import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Atom from "effect/reactivity/Atom";
import { describe, expect, it, vi } from "vite-plus/test";

import "~/index.css";
import { render } from "../../test/render";
import { AccessClientsSettings } from "../components/settings/AccessClientsSettings";

const environmentId = EnvironmentId.make("local");

const state = vi.hoisted(() => ({
  linkedEnvironmentsEnabled: false as boolean | undefined,
  canWriteSettings: true,
  updateSettings: vi.fn(),
}));

vi.mock(import("../components/settings/accessEnvironments"), () => ({
  accessEnvironmentsAtom: Atom.make([]),
  refreshAccess: vi.fn(),
}));
vi.mock(import("../state/environments"), async (original) => ({
  ...(await original()),
  useEnvironments: (() => ({ environments: [] })) as never,
  useEnvironment: (() =>
    state.linkedEnvironmentsEnabled === undefined
      ? null
      : {
          serverConfig: {
            settings: { linkedEnvironmentsEnabled: state.linkedEnvironmentsEnabled },
          },
        }) as never,
}));
vi.mock(import("../state/session"), async (original) => ({
  ...(await original()),
  useEnvironmentScope: (() => state.canWriteSettings) as never,
}));
vi.mock(import("../hooks/useSettings"), async (original) => ({
  ...(await original()),
  useUpdateEnvironmentSettings: (() => state.updateSettings) as never,
}));

const NOTE = "Linked environments is off, so other machines cannot link to this one.";

const renderHeader = () =>
  render(
    <AccessClientsSettings
      environmentId={environmentId}
      onOpenRequest={() => {}}
      onCreateLink={() => {}}
      createLink={<button type="button">Create link</button>}
    />,
  );

describe("Create link with Linked environments off", () => {
  it("says so beside Create link, and Turn on switches the beta on", async () => {
    state.linkedEnvironmentsEnabled = false;
    state.canWriteSettings = true;
    state.updateSettings.mockReset();
    await using screen = await renderHeader();

    await expect.element(screen.getByText(NOTE)).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Create link" })).toBeVisible();
    await screen.getByRole("button", { name: "Turn on" }).click();
    expect(state.updateSettings).toHaveBeenCalledWith({ linkedEnvironmentsEnabled: true });
  });

  it("disables Turn on for a connection that cannot change settings", async () => {
    state.linkedEnvironmentsEnabled = false;
    state.canWriteSettings = false;
    await using screen = await renderHeader();

    await expect.element(screen.getByRole("button", { name: "Turn on" })).toBeDisabled();
  });

  it("shows nothing while the beta is on or the setting is unknown", async () => {
    for (const enabled of [true, undefined]) {
      state.linkedEnvironmentsEnabled = enabled;
      await using screen = await renderHeader();

      await expect.element(screen.getByRole("button", { name: "Create link" })).toBeVisible();
      expect(screen.getByText(NOTE).query()).toBeNull();
    }
  });
});
