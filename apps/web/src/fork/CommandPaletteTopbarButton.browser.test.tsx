import type { ResolvedKeybindingsConfig } from "@t3tools/contracts/keybindings";
import { compileResolvedKeybindingsConfig } from "@t3tools/shared/keybindings";
import type * as Atom from "effect/reactivity/Atom";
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

// The hint must never be cut: either the whole button fits its slot, or there is no hint.
function hintIsWholeOrAbsent(button: HTMLElement) {
  const hint = button.querySelector("[data-palette-shortcut-hint]");
  if (hint && hint.scrollWidth > hint.clientWidth) return false;
  const slot = document.querySelector("[data-palette-hint-probe]")!.parentElement!;
  return (
    hint === null || button.getBoundingClientRect().width <= slot.getBoundingClientRect().width
  );
}

describe("command palette top bar button", () => {
  it("opens the palette and shows the palette's own shortcut, hidden when unbound", async () => {
    await page.viewport(1280, 800);
    using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("Win32");
    await bind("mod+k");
    // The desktop header, back/forward included, in a sidebar wider than the default.
    await using screen = await render(
      <AppAtomRegistryProvider>
        <SidebarProvider>
          <PaletteMount />
          <div data-testid="sidebar" style={{ width: 320 }}>
            <SidebarChromeHeader isElectron />
          </div>
        </SidebarProvider>
      </AppAtomRegistryProvider>,
    );

    const button = screen.getByRole("button", { name: "Search and commands" });
    await expect.element(screen.getByRole("button", { name: "Go back" })).toBeVisible();
    await expect.element(button.getByText("Ctrl+K")).toBeVisible();
    expect(hintIsWholeOrAbsent(button.element() as HTMLElement)).toBe(true);

    // At the default width, how much room is left depends on the font.
    screen.getByTestId("sidebar").element().setAttribute("style", "width: 256px");
    await expect.poll(() => hintIsWholeOrAbsent(button.element() as HTMLElement)).toBe(true);

    screen.getByTestId("sidebar").element().setAttribute("style", "width: 320px");
    await bind("mod+shift+p");
    await expect.element(button.getByText("Ctrl+Shift+P")).toBeVisible();
    expect(hintIsWholeOrAbsent(button.element() as HTMLElement)).toBe(true);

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

    const button = screen.getByRole("button", { name: "Search and commands" });
    await expect.element(button).toBeVisible();
    // It fits, so it is rendered, and only the phone breakpoint hides it.
    await expect.poll(() => button.getByText("Ctrl+K").query()).not.toBeNull();
    expect(button.getByText("Ctrl+K").element().checkVisibility()).toBe(false);
  });
});
