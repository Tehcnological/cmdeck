import { RegistryContext } from "@effect/atom-react";
import { EnvironmentId } from "@t3tools/contracts";
import { type Atom, AtomRegistry } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "../../index.css";
import { render } from "../../../test/render";
import { LocalEnginesSection } from "./LocalEnginesSection";

const environmentId = EnvironmentId.make("laptop");
const state = vi.hoisted(() => ({ registered: true }));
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
