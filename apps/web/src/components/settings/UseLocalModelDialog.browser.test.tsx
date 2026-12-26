import { RegistryContext } from "@effect/atom-react";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { InferenceDiscoveryResult } from "@t3tools/contracts/inference";
import type { ServerProvider } from "@t3tools/contracts/server";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { expect, it, vi } from "vite-plus/test";

import "~/index.css";
import { act, render } from "../../../test/render";

const state = vi.hoisted(() => ({
  runningTerminalIds: null as unknown,
  providers: null as unknown,
  config: null as unknown,
  discover: vi.fn(),
  refreshServers: vi.fn(),
  refreshProviders: vi.fn(),
  saveSettings: vi.fn(),
  openTerminal: vi.fn(),
  writeTerminal: vi.fn(),
  closeTerminal: vi.fn(),
}));

vi.mock(import("@t3tools/client-runtime/state/runtime"), async (original) => ({
  ...(await original()),
  runAtomCommand: ((_registry: unknown, _command: unknown, args: unknown) =>
    state.discover(args)) as never,
}));
vi.mock(import("../../state/session"), async (original) => ({
  ...(await original()),
  useEnvironmentScope: (() => true) as never,
  readEnvironmentScope: (() => true) as never,
}));
vi.mock(import("../../hooks/useSettings"), async (original) => ({
  ...(await original()),
  useEnvironmentSettings: (() => DEFAULT_SERVER_SETTINGS) as never,
}));
vi.mock(import("../../state/server"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    serverEnvironment: {
      ...actual.serverEnvironment,
      providersValueAtom: (() => state.providers) as never,
      configValueAtom: (() => state.config) as never,
      discoverInferenceServers: "discover" as never,
      refreshInferenceServers: "refreshServers" as never,
      refreshProviders: "refreshProviders" as never,
      updateSettings: "saveSettings" as never,
    },
  };
});
vi.mock(import("../../state/terminal"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    terminalEnvironment: {
      ...actual.terminalEnvironment,
      open: "openTerminal",
      write: "writeTerminal",
      close: "closeTerminal",
    } as never,
  };
});
vi.mock(import("../../state/terminalSessions"), async (original) => {
  const { useAtomValue } = await import("@effect/atom-react");
  return {
    ...(await original()),
    useThreadRunningTerminalIds: (() =>
      useAtomValue(state.runningTerminalIds as Atom.Atom<ReadonlyArray<string>>)) as never,
  };
});
vi.mock(import("../ThreadTerminalDrawer"), async (original) => ({
  ...(await original()),
  TerminalViewport: ({ terminalLabel }: { readonly terminalLabel: string }) => (
    <div data-terminal-label>{terminalLabel}</div>
  ),
}));
vi.mock(import("../../fork/localEngines/StartLmStudioServer"), () => ({
  StartLmStudioServer: () => null,
}));
vi.mock(import("../../state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: ((command: keyof typeof state) => state[command]) as never,
}));

import { appAtomRegistry } from "../../rpc/atomRegistry";
import { UseLocalModelDialog } from "./UseLocalModelDialog";

const environmentId = EnvironmentId.make("primary");
const discovered: InferenceDiscoveryResult = {
  servers: [
    {
      baseUrl: "http://localhost:11434/v1",
      status: "ready",
      engine: "Ollama",
      models: [{ id: "qwen3" }],
      apiProtocols: ["chat-completions"],
    },
  ],
  searchedListeningPorts: true,
};

function button(label: string) {
  const found = [...document.querySelectorAll("button")].find(
    (element) => element.textContent?.trim() === label,
  );
  if (!found) throw new Error(`Missing button: ${label}`);
  return found;
}

function prepare(result: InferenceDiscoveryResult) {
  state.runningTerminalIds = Atom.make<ReadonlyArray<string>>([]).pipe(Atom.keepAlive);
  state.providers = Atom.make<ReadonlyArray<ServerProvider>>([]).pipe(Atom.keepAlive);
  state.config = Atom.make({
    cwd: "C:/Users/dev",
    environment: { platform: { os: "windows" } },
    keybindings: [],
    settings: DEFAULT_SERVER_SETTINGS,
  }).pipe(Atom.keepAlive);
  state.discover.mockReset().mockResolvedValue(AsyncResult.success(result));
}

async function renderAfterMissingAgent() {
  prepare(discovered);
  state.saveSettings.mockReset().mockResolvedValue(AsyncResult.success(undefined));
  state.refreshServers
    .mockReset()
    .mockImplementation(async ({ input }: { input: { id: string } }) =>
      AsyncResult.success({ inferenceServers: [{ id: input.id, status: "ready" }] }),
    );
  state.refreshProviders
    .mockReset()
    .mockImplementation(async ({ input }: { input: { instanceId: string } }) =>
      AsyncResult.success({ providers: [{ instanceId: input.instanceId, installed: false }] }),
    );
  for (const command of [state.openTerminal, state.writeTerminal, state.closeTerminal]) {
    command.mockReset().mockResolvedValue(AsyncResult.success(undefined));
  }
  const onClose = vi.fn();

  await using stack = new AsyncDisposableStack();
  stack.use(
    await render(
      <RegistryContext.Provider value={appAtomRegistry}>
        <UseLocalModelDialog
          environmentId={environmentId}
          machineLabel="This PC"
          onClose={onClose}
        />
      </RegistryContext.Provider>,
    ),
  );
  await vi.waitFor(() => expect(button("Use this model").disabled).toBe(false));
  await act(async () => button("Use this model").click());
  await vi.waitFor(() => button("Install"));
  const owned = stack.move();
  return { onClose, [Symbol.asyncDispose]: () => owned.disposeAsync() };
}

it("keeps a running agent install open: Try again and closing wait until the command exits", async () => {
  await using screen = await renderAfterMissingAgent();
  const { onClose } = screen;
  await act(async () => button("Install").click());
  await vi.waitFor(() => expect(state.writeTerminal).toHaveBeenCalledOnce());
  // regression: cmdeck#254 the terminal was labelled with the raw driver id ("Install pi")
  await vi.waitFor(() =>
    expect(document.querySelector("[data-terminal-label]")?.textContent).toBe("Install Pi"),
  );
  expect(state.writeTerminal.mock.calls[0]![0].input.data).toMatch(/^npm\.cmd install /);
  const { terminalId } = state.openTerminal.mock.calls[0]![0].input;
  const running = state.runningTerminalIds as Atom.Writable<ReadonlyArray<string>>;

  await act(async () => appAtomRegistry.set(running, [terminalId]));
  expect(button("Try again").disabled).toBe(true);
  expect(button("Cancel").disabled).toBe(true);
  await act(async () => {
    document.activeElement?.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );
  });
  expect(onClose).not.toHaveBeenCalled();
  expect(state.closeTerminal).not.toHaveBeenCalled();

  await act(async () => appAtomRegistry.set(running, []));
  expect(button("Try again").disabled).toBe(false);
  expect(button("Cancel").disabled).toBe(false);
});

// regression: cmdeck#254 Install still installed Pi after the user picked another agent
it("offers Install only while the agent that is missing stays chosen", async () => {
  await using _screen = await renderAfterMissingAgent();
  const openCode = [...document.querySelectorAll("label")].find((label) =>
    label.textContent?.includes("OpenCode"),
  );
  await act(async () => openCode!.click());
  expect(() => button("Install")).toThrow("Missing button: Install");
});

it("says where Unsloth Studio's key comes from and offers to add the server with it", async () => {
  prepare({
    servers: [
      {
        baseUrl: "http://localhost:8888/v1",
        status: "needs-key",
        engine: "Unsloth Studio",
        models: [],
      },
    ],
    searchedListeningPorts: true,
  });
  const onAddWithKey = vi.fn();
  await using _screen = await render(
    <RegistryContext.Provider value={appAtomRegistry}>
      <UseLocalModelDialog
        environmentId={environmentId}
        machineLabel="This PC"
        onClose={vi.fn()}
        onAddWithKey={onAddWithKey}
      />
    </RegistryContext.Provider>,
  );
  await vi.waitFor(() => button("Add with its key"));
  expect(document.body.textContent).toContain(
    "In Unsloth Studio, open Settings, API and create an access token.",
  );
  await act(async () => button("Add with its key").click());
  expect(onAddWithKey).toHaveBeenCalledWith(
    expect.objectContaining({ baseUrl: "http://localhost:8888/v1", engine: "Unsloth Studio" }),
  );
});
