import type { ResolvedKeybindingsConfig } from "@t3tools/contracts";
import { compileResolvedKeybindingsConfig } from "@t3tools/shared/keybindings";
import type { Atom } from "effect/reactivity";
import { page } from "vite-plus/test/browser";
import { describe, expect, it, vi } from "vite-plus/test";

import "~/index.css";
import { act, render } from "../../test/render";
import { useCommandPaletteMount, useCommandPaletteStore } from "../commandPaletteStore";
import { SidebarChromeHeader } from "../components/sidebar/SidebarChrome";
import { SidebarProvider } from "../components/ui/sidebar";
import { AppAtomRegistryProvider, appAtomRegistry } from "../rpc/atomRegistry";

const state = vi.hoisted(() => ({
  keybindings: null as Atom.Writable<ResolvedKeybindingsConfig> | null,
}));

vi.mock(import("../state/server"), async (original) => {
  const { Atom } = await import("effect/reactivity");
  // Kept alive so a value set before the first render is still there when it reads.
  state.keybindings = Atom.make<ResolvedKeybindingsConfig>([]).pipe(Atom.keepAlive);
  return { ...(await original()), primaryServerKeybindingsAtom: state.keybindings };
});

import { CommandPaletteTopbarButton } from "./CommandPaletteTopbarButton";

function PaletteMount() {
  useCommandPaletteMount();
  return null;
}

const bind = (key: string | null) =>
  act(() =>
    appAtomRegistry.set(
      state.keybindings!,
      compileResolvedKeybindingsConfig(
        key ? [{ key, command: "commandPalette.toggle", when: "!terminalFocus" }] : [],
      ),
    ),
  );

describe("command palette top bar button", () => {
  it("opens the palette and shows the palette's own shortcut, hidden when unbound", async () => {
    await page.viewport(1280, 800);
    using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("Win32");
    await bind("mod+k");
    // The desktop header at the default sidebar width, back/forward included.
    await using screen = await render(
      <AppAtomRegistryProvider>
        <SidebarProvider>
          <PaletteMount />
          <div style={{ width: 256 }}>
            <SidebarChromeHeader isElectron />
          </div>
        </SidebarProvider>
      </AppAtomRegistryProvider>,
    );

    const button = screen.getByRole("button", { name: "Search and commands" });
    await expect.element(screen.getByRole("button", { name: "Go back" })).toBeVisible();
    const hint = screen.getByText("Ctrl+K");
    await expect.element(hint).toBeVisible();
    const hintElement = hint.element();
    expect(hintElement.scrollWidth).toBeLessThanOrEqual(hintElement.clientWidth);

    await bind("mod+shift+p");
    await expect.element(button).toHaveTextContent("Ctrl+Shift+P");

    await bind(null);
    await expect.element(button).toHaveTextContent("");

    expect(useCommandPaletteStore.getState().open).toBe(false);
    await button.click();
    expect(useCommandPaletteStore.getState().open).toBe(true);
  });

  it("drops the hint at phone width", async () => {
    await page.viewport(390, 800);
    await bind("mod+k");
    await using screen = await render(
      <AppAtomRegistryProvider>
        <SidebarProvider>
          <CommandPaletteTopbarButton />
        </SidebarProvider>
      </AppAtomRegistryProvider>,
    );

    await expect.element(screen.getByRole("button", { name: "Search and commands" })).toBeVisible();
    await expect.element(screen.getByText("Ctrl+K")).not.toBeVisible();
  });
});
