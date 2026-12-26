import { RegistryContext } from "@effect/atom-react";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "../../index.css";
import { render } from "../../../test/render";
import { LocalEnginesSection } from "./LocalEnginesSection";

const environmentId = EnvironmentId.make("laptop");
const state = vi.hoisted(() => ({ registered: true, studio: false, studioManaged: false }));
const settings = vi.hoisted(() => ({ atom: null as unknown }));

vi.mock(import("@t3tools/client-runtime/state/runtime"), async (original) => {
  const { Atom: A, AsyncResult: R } = await import("effect/reactivity");
  const actual = await original();
  // The server reports an engine registered by matching it against its inference server list.
  const list = A.make(() =>
    R.success({
      checkedAt: "2026-11-30T00:00:00.000Z",
      engines: [
        {
          kind: "ollama",
          supported: true,
          installed: true,
          running: true,
          managed: false,
          baseUrl: "http://127.0.0.1:11434/v1",
          launchConfig: {},
          capabilities: { pull: true, remove: true, loadUnload: false },
          models: [],
          pulling: [],
          logs: [],
          ...(state.registered ? { registeredServerId: "ollama-local" } : {}),
        },
        // Started from Studio's own app: it answers, but lists models only with its key.
        ...(state.studio
          ? [
              {
                kind: "unsloth-studio",
                supported: true,
                installed: true,
                running: true,
                managed: state.studioManaged,
                baseUrl: "http://127.0.0.1:8888/v1",
                launchConfig: {},
                capabilities: { pull: false, remove: false, loadUnload: true },
                models: [],
                pulling: [],
                logs: [],
                portIssue: "unauthorized",
              },
            ]
          : []),
      ],
    }),
  );
  const allowed = A.make(true);
  return {
    ...actual,
    createEnvironmentRpcQueryAtomFamily: ((runtime: never, options: { label: string }) =>
      options.label === "environment-data:cmdeck:local-engines"
        ? () => list
        : actual.createEnvironmentRpcQueryAtomFamily(runtime, options as never)) as never,
    createEnvironmentRpcCommand: ((runtime: never, options: { label: string }) => ({
      ...actual.createEnvironmentRpcCommand(runtime, options as never),
      permissionAtom: () => allowed,
    })) as never,
  };
});
vi.mock(import("../../state/server"), async (original) => {
  const { Atom: A } = await import("effect/reactivity");
  const actual = await original();
  settings.atom = A.make<unknown>({ inferenceServers: { "ollama-local": {} } });
  return {
    ...actual,
    serverEnvironment: {
      ...actual.serverEnvironment,
      settingsValueAtom: (() => settings.atom) as never,
    },
  };
});
vi.mock(import("../../components/settings/SettingsScopeContext"), async (original) => ({
  ...(await original()),
  useSettingsScope: (() => ({ environment: { environmentId } })) as never,
}));

it("offers to add an engine again once its inference server is removed", async () => {
  state.registered = true;
  const registry = AtomRegistry.make();
  await using _screen = await render(
    <RegistryContext.Provider value={registry}>
      <LocalEnginesSection />
    </RegistryContext.Provider>,
  );

  await expect.element(page.getByText("Port 11434 · Inference server")).toBeVisible();
  expect(page.getByRole("button", { name: "Add as inference server" }).elements()).toEqual([]);

  state.registered = false;
  registry.set(settings.atom as Atom.Writable<unknown>, { inferenceServers: {} });

  await expect.element(page.getByRole("button", { name: "Add as inference server" })).toBeVisible();
  await expect.element(page.getByText("Port 11434", { exact: true })).toBeVisible();
});

it("offers only Add with its key for a running Unsloth Studio, prefilled with its address", async () => {
  state.registered = true;
  state.studio = true;
  await using _screen = await render(
    <RegistryContext.Provider value={AtomRegistry.make()}>
      <LocalEnginesSection />
    </RegistryContext.Provider>,
  );

  await expect.element(page.getByText("Unsloth Studio", { exact: true })).toBeVisible();
  await expect.element(page.getByText(/create an access token/i)).toBeVisible();
  expect(page.getByText(/rejected the API key/).elements()).toEqual([]);
  // Ollama's card keeps its Restart and Stop; Studio's card adds none.
  expect(page.getByRole("button", { name: "Stop" }).elements()).toHaveLength(1);

  await page.getByRole("button", { name: "Add with its key" }).click();
  await expect.element(page.getByRole("dialog")).toBeVisible();
  const values = [...document.querySelectorAll<HTMLInputElement>("[role=dialog] input")].map(
    (input) => input.value,
  );
  expect(values).toContain("http://127.0.0.1:8888/v1");
  expect(values).toContain("Unsloth Studio");
  state.studio = false;
});

it("keeps Stop for a Studio CMDeck started before it has a key, and never offers a LAN bind", async () => {
  state.registered = true;
  state.studio = true;
  state.studioManaged = true;
  await using _screen = await render(
    <RegistryContext.Provider value={AtomRegistry.make()}>
      <LocalEnginesSection />
    </RegistryContext.Provider>,
  );

  await expect.element(page.getByRole("button", { name: "Add with its key" })).toBeVisible();
  // One Stop and one Restart each for Ollama and the Studio CMDeck holds.
  expect(page.getByRole("button", { name: "Stop" }).elements()).toHaveLength(2);
  expect(page.getByRole("button", { name: "Restart" }).elements()).toHaveLength(2);

  await page.getByText("Launch settings").nth(1).click();
  await expect.element(page.getByText("Extra arguments").nth(0)).toBeVisible();
  // Ollama's card is closed, so a "Reachable from" select here would be Studio's.
  expect(page.getByRole("combobox", { name: "Reachable from" }).elements()).toEqual([]);
  state.studio = false;
  state.studioManaged = false;
});
