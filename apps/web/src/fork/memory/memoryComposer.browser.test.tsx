import { createMemoryHistory } from "@tanstack/react-router";
import {
  CMDECK_WS_METHODS,
  MessageId,
  RunId,
  type MemoryItem,
  type ThreadMemoryMode,
} from "@t3tools/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { expect, it, vi } from "vite-plus/test";
import { cdp, page, userEvent } from "vite-plus/test/browser";

import { AppRoot } from "~/AppRoot";
// The route loads ChatView lazily; importing it here keeps its first transform out of the timeout.
import "~/components/ChatView";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import {
  ENVIRONMENT_ID,
  answerRpc,
  dispatchedCommands,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
  type FakeThread,
} from "../../../test/fakeEnvironment";
import { render } from "../../../test/render";

// The socket is the only fake layer.
vi.mock(
  "../../../../../packages/client-runtime/src/connection/driver.ts",
  async (importOriginal) => {
    const [actual, { fakeDriver }, Layer] = await Promise.all([
      importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
      import("../../../test/fakeEnvironment"),
      import("effect/Layer"),
    ]);
    return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
  },
);

vi.mock(import("~/rpc/requestLatencyState"), async (original) => ({
  ...(await original()),
  trackRpcRequestSent: () => {},
}));

const insertText = (text: string) => cdp().send("Input.insertText", { text });

/** Holds each `/remember` save until `release` answers the oldest one. */
function holdRemember(): Disposable & {
  readonly calls: Array<{ readonly content: string }>;
  release: () => void;
} {
  const calls: Array<{ readonly content: string }> = [];
  const waiting: Array<() => void> = [];
  const answer = answerRpc(
    CMDECK_WS_METHODS.memoryRemember,
    (input: { readonly threadId: string; readonly content: string }) => {
      calls.push(input);
      const item: MemoryItem = {
        id: `item-${calls.length}`,
        scope: "project:render",
        kind: "rule",
        content: input.content,
        provenance: "user_explicit",
        status: "active",
        originThreadId: null,
        createdAt: "2026-11-30T00:00:00.000Z",
        updatedAt: "2026-11-30T00:00:00.000Z",
      } as MemoryItem;
      return Effect.promise(() => new Promise<void>((resolve) => waiting.push(resolve))).pipe(
        Effect.as(item),
      );
    },
  );
  return {
    calls,
    release: () => waiting.shift()?.(),
    [Symbol.dispose]: () => answer[Symbol.dispose](),
  };
}

async function openThread(thread: FakeThread, options?: { readonly acceptCommands?: boolean }) {
  const environment = installFakeEnvironment([thread], {
    acceptCommands: options?.acceptCommands ?? false,
    settings: { cmdeck: { memoryEnabled: true } },
  });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  // AppRoot brings its own router.
  const app = await render(<AppRoot router={router} />, { router: false });
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
  const editor = page.getByRole("textbox", { name: `Message ${thread.title}`, exact: true });
  return {
    editor,
    [Symbol.asyncDispose]: async () => {
      await app[Symbol.asyncDispose]();
      environment[Symbol.dispose]();
    },
  };
}

it("/remember saves once per press and keeps a draft typed while it saved", async () => {
  using remember = holdRemember();
  await using view = await openThread(threadWithHistory("remember-draft", 1));

  await userEvent.click(view.editor);
  await insertText("/remember use tabs");
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(remember.calls).toHaveLength(1));
  // A second press while the first save is pending saves nothing more.
  await userEvent.keyboard("{Enter}");
  await expect.element(page.getByText("Still sending your previous message.")).toBeVisible();
  await insertText(" and spaces");
  remember.release();
  await expect.element(page.getByText("Remembered for this project")).toBeVisible();
  expect(remember.calls).toHaveLength(1);
  await expect.element(view.editor).toHaveTextContent("/remember use tabs and spaces");

  // With the draft unchanged, a save clears it.
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(remember.calls).toHaveLength(2));
  expect(remember.calls[1]?.content).toBe("use tabs and spaces");
  remember.release();
  await vi.waitFor(() => expect((view.editor.element() as HTMLElement).innerText.trim()).toBe(""));
});

it("saving a queued message edited to /remember updates the message", async () => {
  using remember = holdRemember();
  const thread = threadWithHistory("remember-queued", 1);
  const [done] = thread.runs;
  if (done === undefined) throw new Error("thread has no run");
  const queued = {
    ...done,
    id: RunId.make("remember-queued-run-1"),
    ordinal: 2,
    userMessageId: MessageId.make("remember-queued-user-1"),
    status: "queued" as const,
    startedAt: null,
    completedAt: null,
  };
  await using view = await openThread(
    { ...thread, runs: [...thread.runs, queued] },
    { acceptCommands: true },
  );

  await page.getByRole("button", { name: "Edit queued message" }).click();
  await userEvent.click(view.editor);
  await userEvent.keyboard("{Control>}a{/Control}");
  await insertText("/remember use tabs");
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() =>
    expect(dispatchedCommands()).toContainEqual(
      expect.objectContaining({ type: "queued-run.edit", text: "/remember use tabs" }),
    ),
  );
  expect(remember.calls).toHaveLength(0);
});

it("the memory chip reads the thread's mode again when its menu opens", async () => {
  let mode: ThreadMemoryMode = "persistent";
  using _mode = answerRpc(CMDECK_WS_METHODS.memoryThreadMode, () => Effect.sync(() => ({ mode })));
  await using _view = await openThread(threadWithHistory("remember-chip", 1));

  const chip = page.getByRole("button", { name: /^Memory: / });
  await expect.element(chip).toHaveAccessibleName("Memory: Persistent");
  // An agent or another device makes the thread incognito.
  mode = "incognito";
  await chip.click();
  await expect.element(page.getByRole("menuitem", { name: "Promote to persistent" })).toBeVisible();
  await expect.element(chip).toHaveAccessibleName("Memory: Incognito");
});
