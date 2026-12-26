import "~/index.css";

import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { mSource } from "gt-react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../test/render";
import { RightPanelTabs, type RightPanelTabsProps } from "../components/RightPanelTabs";
import { DraftId, useComposerDraftStore } from "../composerDraftStore";
import type { ThreadRouteTarget } from "../threadRoutes";
import { selectActiveRightPanelSurface, useRightPanelStore } from "../rightPanelStore";
import * as Modules from "./panelModules";

const environmentId = EnvironmentId.make("environment-surfaces");
const threadRef = scopeThreadRef(environmentId, ThreadId.make("surface-thread"));
const draftThreadRef = scopeThreadRef(environmentId, ThreadId.make("draft-thread"));
const route = vi.hoisted(() => ({ target: null as ThreadRouteTarget | null }));

vi.mock(import("../hooks/useThreadRouteTarget"), async (original) => ({
  ...(await original()),
  useThreadRouteTarget: () => route.target,
}));
const TABS = Object.values(Modules).map(({ panelTab }) => ({
  ...panelTab,
  name: mSource(panelTab.title),
}));

function tabs(activeSurfaceId: string | null) {
  const noop = () => {};
  const props: RightPanelTabsProps = {
    mode: "inline",
    open: true,
    keybindings: [],
    getShortcutContext: () => ({
      terminalFocus: false,
      terminalOpen: false,
      previewFocus: false,
      previewOpen: true,
      isWeb: true,
      isDesktop: false,
    }),
    surfaces: activeSurfaceId === null ? [] : [{ id: "diff", kind: "diff" }],
    environmentId,
    activeSurfaceId,
    pendingSurfaceIds: new Set(),
    previewSessions: {},
    desktopByTabId: {},
    terminalLabelsById: new Map(),
    onActivate: noop,
    onCloseSurface: noop,
    onCloseSelectedSurfaces: noop,
    onCloseOtherSurfaces: noop,
    onCloseSurfacesToRight: noop,
    onCloseAllSurfaces: noop,
    onCopyFilePath: noop,
    onAddBrowser: noop,
    onAddBrowserInProfile: noop,
    onAddTerminal: noop,
    onAddDiff: noop,
    onAddFiles: noop,
    onAddPullRequest: noop,
    onAddPullRequests: noop,
    onAddDevice: noop,
    browserAvailable: true,
    terminalAvailable: true,
    diffAvailable: true,
    filesAvailable: true,
    pullRequestAvailable: true,
    pullRequestsAvailable: true,
    deviceAvailable: true,
    children: null,
  };
  return <RightPanelTabs {...props} />;
}

function activeKind(ref = threadRef) {
  return selectActiveRightPanelSurface(useRightPanelStore.getState().byThreadKey, ref)?.kind;
}

describe("Open a surface lists the CMDeck panel tabs from panelModules", () => {
  it("each row in the empty panel opens the cmdeck surface on its tab", async () => {
    route.target = { kind: "server", threadRef };
    await using screen = await render(tabs(null));
    const launcher = screen.getByLabelText("Open a surface");
    const keys = launcher.element().getAttribute("data-surface-launcher-keys") ?? "";
    expect(new Set(keys.toLowerCase()).size).toBe(keys.length);
    for (const tab of TABS) {
      expect(keys).toContain(tab.shortcut);
      useRightPanelStore.getState().close(threadRef);
      await screen.getByRole("button", { name: tab.name, exact: false }).click();
      expect(activeKind()).toBe("cmdeck");
    }
  });

  it("the new-tab menu lists the same rows", async () => {
    route.target = { kind: "server", threadRef };
    await using screen = await render(tabs("diff"));
    await screen.getByRole("button", { name: "Add panel surface" }).click();
    for (const tab of TABS) {
      await expect
        .element(page.getByRole("menuitem", { name: tab.name, exact: false }))
        .toBeVisible();
    }
    useRightPanelStore.getState().close(threadRef);
    await page.getByRole("menuitem", { name: "Work ledger", exact: false }).click();
    expect(activeKind()).toBe("cmdeck");
  });

  it("a new-thread draft gets only the tabs that work there, such as Work ledger", async () => {
    const draftId = DraftId.make("draft-1");
    const projectRef = scopeProjectRef(environmentId, ProjectId.make("draft-project"));
    useComposerDraftStore.getState().setProjectDraftThreadId(projectRef, draftId, {
      threadId: draftThreadRef.threadId,
    });
    using _clearDraft = {
      [Symbol.dispose]() {
        useComposerDraftStore.getState().clearProjectDraftThreadId(projectRef);
        useComposerDraftStore.getState().clearDraftThread(draftThreadRef);
      },
    };
    route.target = { kind: "draft", draftId };
    await using screen = await render(tabs(null));
    await screen.getByRole("button", { name: "Work ledger", exact: false }).click();
    expect(activeKind(draftThreadRef)).toBe("cmdeck");
    expect(screen.getByRole("button", { name: "Agent room", exact: false }).query()).toBeNull();
  });
});
