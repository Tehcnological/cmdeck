import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { useMessages } from "gt-react";
import { BrainIcon } from "lucide-react";
import { create } from "zustand";

import { Toggle, ToggleGroup } from "../components/ui/toggle-group";
import type { MessageResolver } from "../i18n/messages";
import { rightPanelHostRef, useRightPanelStore } from "../rightPanelStore";
import * as Modules from "./panelModules";

type ForkPanelTab = (typeof Modules)[keyof typeof Modules]["panelTab"];
type ForkPanelTabId = ForkPanelTab["id"];

/**
 * Tabs of the right panel's one fork surface (`cmdeck`). Each module's panel (listed in
 * `panelModules.ts`) exports its `panelTab`; the thread's memory comes first.
 */
const FORK_PANEL_TABS: ReadonlyArray<ForkPanelTab> = Object.values(Modules)
  .map((module) => module.panelTab)
  .toSorted((a, b) => a.order - b.order);

const useActiveTab = create<{
  readonly id: ForkPanelTabId | null;
  /** By panel host: a side chat opens the surface in its parent's panel but shows itself. */
  readonly threadByHost: Readonly<Record<string, ScopedThreadRef>>;
}>(() => ({ id: null, threadByHost: {} }));

/** Opens the thread's fork surface on one tab. */
export function openForkPanel(threadRef: ScopedThreadRef, tab: ForkPanelTabId) {
  const hostKey = scopedThreadKey(rightPanelHostRef(threadRef));
  useActiveTab.setState((state) => ({
    id: tab,
    threadByHost: { ...state.threadByHost, [hostKey]: threadRef },
  }));
  useRightPanelStore.getState().open(threadRef, "cmdeck");
}

/** The surface's tab title: its only tab's, or CMDeck once there are several. */
export function forkPanelTitle(resolve: MessageResolver): string {
  const [only] = FORK_PANEL_TABS;
  return FORK_PANEL_TABS.length === 1 && only !== undefined ? resolve(only.title) : "CMDeck";
}

export function ForkPanelIcon() {
  return <BrainIcon className="size-3 shrink-0" />;
}

export function ForkPanel({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  const messages = useMessages();
  const activeId = useActiveTab((state) => state.id);
  const shownRef =
    useActiveTab((state) => state.threadByHost[scopedThreadKey(threadRef)]) ?? threadRef;
  const active = FORK_PANEL_TABS.find((tab) => tab.id === activeId) ?? FORK_PANEL_TABS[0];
  if (active === undefined) return null;
  return (
    <div className="flex h-full min-h-0 flex-col">
      {FORK_PANEL_TABS.length > 1 ? (
        <div className="border-b px-3 py-2">
          <ToggleGroup
            value={[active.id]}
            onValueChange={(value: ReadonlyArray<string>) => {
              const [next] = value;
              if (next !== undefined) useActiveTab.setState({ id: next as ForkPanelTabId });
            }}
          >
            {FORK_PANEL_TABS.map((tab) => (
              <Toggle key={tab.id} value={tab.id}>
                {messages(tab.title)}
              </Toggle>
            ))}
          </ToggleGroup>
        </div>
      ) : null}
      <div className="min-h-0 flex-1">
        <active.Content threadRef={shownRef} />
      </div>
    </div>
  );
}
