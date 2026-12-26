import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../test/render";
import { hostRightPanel } from "../rightPanelStore";
import { ForkPanel, openForkPanel } from "./panels";

vi.mock(import("./memory/MemoryUsedPanel"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    panelTab: {
      ...actual.panelTab,
      Content: ({ threadRef }: { readonly threadRef: ScopedThreadRef }) => (
        <p>Showing {threadRef.threadId}</p>
      ),
    },
  };
});

const environmentId = EnvironmentId.make("environment-panels");
const parent = scopeThreadRef(environmentId, ThreadId.make("parent-thread"));
const sideChat = scopeThreadRef(environmentId, ThreadId.make("side-chat-thread"));

it("a side chat's memory tab, open in its parent's panel, shows the side chat", async () => {
  const unhost = hostRightPanel(sideChat, parent);
  using _hosted = { [Symbol.dispose]: unhost };
  openForkPanel(sideChat, "memory");
  await using screen = await render(<ForkPanel threadRef={parent} />, { router: false });
  await expect.element(screen.getByText("Showing side-chat-thread")).toBeVisible();

  // Opened from the parent itself, it shows the parent again.
  openForkPanel(parent, "memory");
  await expect.element(screen.getByText("Showing parent-thread")).toBeVisible();
});
