import { EnvironmentId, ProjectId, ProviderInstanceId } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "../../index.css";
import { render } from "../../../test/render";

const environmentId = EnvironmentId.make("desk");
const app = ProjectId.make("project-app");
const sent = vi.hoisted(() => [] as Array<unknown>);
const canWrite = Atom.make(true);

vi.mock(import("./decisionConsentCommand"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    setDecisionConsent: { ...actual.setDecisionConsent, permissionAtom: () => canWrite },
  };
});
vi.mock(import("../../state/entities"), async (original) => ({
  ...(await original()),
  useProjects: (() => [{ id: app, title: "App", environmentId }]) as never,
}));
vi.mock(import("../../state/query"), async (original) => ({
  ...(await original()),
  useEnvironmentQuery: (() => ({
    data: {
      model: { instanceId: ProviderInstanceId.make("ollama"), model: "qwen3", local: true },
      consents: [
        {
          point: "modelRouting",
          projectId: null,
          source: "local",
          grantedAt: "2026-12-01T00:00:00.000Z",
        },
      ],
      optOuts: [],
    },
    error: null,
    isPending: false,
    refresh: vi.fn(),
  })) as never,
}));
vi.mock(import("../../state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: (() => (value: { readonly input: unknown }) => {
    sent.push(value.input);
    return Promise.resolve({ _tag: "Success", value: undefined });
  }) as never,
}));

import { DecisionConsentsSection } from "./DecisionConsentsSection";

it("sends off and remote consents for one project", async () => {
  await using _screen = await render(<DecisionConsentsSection environmentId={environmentId} />);

  const project = page.getByRole("combobox", { name: "Scheduled task model for App" });
  // All projects is Local, so the project follows it until it has its own choice.
  await expect.element(project).toHaveTextContent("Local model only");

  await project.click();
  await page.getByRole("option", { name: "Off" }).click();
  await project.click();
  await page.getByRole("option", { name: "Any model" }).click();

  await vi.waitFor(() =>
    expect(sent).toEqual([
      { point: "modelRouting", projectId: app, source: "off" },
      { point: "modelRouting", projectId: app, source: "remote" },
    ]),
  );
});
