import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Cause from "effect/Cause";
import * as Atom from "effect/reactivity/Atom";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "../index.css";
import { render } from "../../test/render";
import { WorkflowStart } from "./WorkflowStart";

const environmentId = EnvironmentId.make("laptop");
const state = vi.hoisted(() => ({
  started: [] as Array<unknown>,
  refusal: null as string | null,
}));
const canStart = Atom.make(true);

vi.mock(import("./workflowStartCommand"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    startWorkflow: { ...actual.startWorkflow, permissionAtom: () => canStart },
  };
});
vi.mock(import("../state/query"), async (original) => ({
  ...(await original()),
  useEnvironmentQuery: ((request: unknown) => ({
    data:
      request === null
        ? null
        : {
            workflows: [
              { name: "code-review", version: 1, triggers: [] },
              { name: "nightly", version: 2, triggers: ["daily at 09:00"] },
            ],
            runs: [],
            questions: [],
          },
    error: null,
    isPending: false,
    refresh: vi.fn(),
  })) as never,
}));
vi.mock(import("../state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: (() => (value: { readonly input: unknown }) => {
    state.started.push(value.input);
    return Promise.resolve(
      state.refusal === null
        ? { _tag: "Success", value: { runId: "run-7" } }
        : { _tag: "Failure", cause: Cause.fail(new Error(state.refusal)) },
    );
  }) as never,
}));

it("starts the picked workflow with the JSON typed, and shows what the server refuses", async () => {
  state.started = [];
  state.refusal = "Missing key project";
  const onStarted = vi.fn();
  await using _screen = await render(
    <WorkflowStart environmentId={environmentId} file={null} onStarted={onStarted} />,
  );

  await page.getByRole("button", { name: "Start" }).click();
  const dialog = page.getByRole("dialog");
  await expect.element(dialog.getByText("Start a workflow run")).toBeVisible();
  const start = dialog.getByRole("button", { name: "Start" });

  const input = dialog.getByLabelText("Input");
  await input.fill('{project: "acme"}');
  await expect.element(dialog.getByText("The input is not valid JSON.")).toBeVisible();
  await expect.element(start).toBeDisabled();

  await input.fill('{"url": "https://github.com/acme/app/pull/5"}');
  await start.click();
  await expect.element(dialog.getByRole("alert")).toHaveTextContent("Missing key project");
  expect(onStarted).not.toHaveBeenCalled();

  state.refusal = null;
  await input.fill('{"project": "acme", "url": "https://github.com/acme/app/pull/5"}');
  await start.click();
  await vi.waitFor(() => expect(onStarted).toHaveBeenCalledWith("run-7"));
  await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
  expect(state.started).toHaveLength(2);
  expect(state.started[1]).toMatchObject({
    workflow: "code-review",
    input: { project: "acme", url: "https://github.com/acme/app/pull/5" },
  });
  // Each press is its own run; the key keeps a retry of one press from starting two.
  const keys = state.started.map((sent) => (sent as { idempotencyKey: string }).idempotencyKey);
  expect(new Set(keys).size).toBe(2);
});
