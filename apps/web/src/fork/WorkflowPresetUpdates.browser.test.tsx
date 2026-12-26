import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Atom from "effect/reactivity/Atom";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "../index.css";
import { render } from "../../test/render";
import { WorkflowPresetUpdates } from "./WorkflowPresetUpdates";

const environmentId = EnvironmentId.make("laptop");
const state = vi.hoisted(() => ({ updated: false }));
const canUpdate = Atom.make(true);

vi.mock(import("./presetUpdates"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    presetStatus: ((request: { readonly input: unknown }) =>
      Object.assign(Atom.make(0), { input: request.input })) as never,
    updatePreset: { ...actual.updatePreset, permissionAtom: () => canUpdate },
  };
});
vi.mock(import("../state/query"), async (original) => ({
  ...(await original()),
  useEnvironmentQuery: ((request: { readonly input: { readonly review?: string } }) => ({
    data: {
      presets: [
        {
          id: "ops",
          name: "ops-mission-control.ts",
          title: "Ops",
          state: state.updated ? "current" : "outdated",
          kept: false,
        },
      ],
      ...(request.input.review === undefined
        ? {}
        : { review: { id: "ops", name: "ops-mission-control.ts", sha256: "abc", patch: "" } }),
    },
    error: null,
    isPending: false,
    refresh: vi.fn(),
  })) as never,
}));
vi.mock(import("../state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: (() => () => {
    state.updated = true;
    return Promise.resolve({ _tag: "Success", value: { backup: "preset-backups/ops.ts" } });
  }) as never,
}));

it("drops the pending-update copy once the last preset is updated", async () => {
  state.updated = false;
  await using _screen = await render(<WorkflowPresetUpdates environmentId={environmentId} />);

  const body = page.getByText("CMDeck ships newer versions of presets you added.", {
    exact: false,
  });
  await expect.element(body).toBeVisible();
  await page.getByRole("button", { name: "Review" }).click();
  await page.getByRole("button", { name: "Update preset" }).click();

  await expect.element(page.getByText("Workflow presets are up to date")).toBeVisible();
  await expect
    .element(page.getByText("Updated ops-mission-control.ts.", { exact: false }))
    .toBeVisible();
  await expect.element(body).not.toBeInTheDocument();
});
