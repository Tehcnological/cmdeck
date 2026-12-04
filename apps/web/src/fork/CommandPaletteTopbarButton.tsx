import { useAtomValue } from "@effect/atom-react";
import { useGT } from "gt-react";
import { SearchIcon } from "lucide-react";
import { useState } from "react";

import { openCommandPalette } from "~/commandPaletteBus";
import { Button } from "~/components/ui/button";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { useSidebarMobile } from "~/components/ui/sidebar";
import { shortcutLabelForCommand } from "~/keybindings";
import { observeResize } from "~/lib/observeResize";
import { primaryServerKeybindingsAtom } from "~/state/server";

// Plain text, not a Kbd chip: beside back/forward at the default desktop sidebar width
// there is room for little more than the icon.
const HINT_CLASS = "-ms-0.5 whitespace-nowrap font-normal text-2xs text-muted-foreground";

/** Opens the command palette from the top bar, so people who don't know the shortcut find it. */
export function CommandPaletteTopbarButton() {
  const gt = useGT();
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const shortcutLabel = shortcutLabelForCommand(keybindings, "commandPalette.toggle");
  const label = gt`Search and commands`;
  const [hintFits, setHintFits] = useState(false);

  // The hint shows only whole: the slot must hold the icon-only button, the gap and the
  // hint's natural width, measured from an invisible copy so fonts can't truncate it.
  const observeSlot = (slot: HTMLDivElement) => {
    const probe = slot.querySelector<HTMLElement>("[data-palette-hint-probe]");
    const button = slot.querySelector("button");
    if (!probe || !button) return;
    return observeResize([slot, probe], () => {
      const hint = button.querySelector("[data-palette-shortcut-hint]");
      const gap = Number.parseFloat(getComputedStyle(button).columnGap) || 0;
      const hintWidth = hint?.getBoundingClientRect().width ?? 0;
      const iconOnly = button.getBoundingClientRect().width - (hintWidth > 0 ? hintWidth + gap : 0);
      const needed = iconOnly + gap + probe.getBoundingClientRect().width;
      setHintFits(slot.getBoundingClientRect().width >= needed);
    });
  };

  return (
    <div className="relative ml-auto flex min-w-7 flex-1 justify-end" ref={observeSlot}>
      <span
        aria-hidden="true"
        className={`invisible absolute ${HINT_CLASS}`}
        data-palette-hint-probe=""
      >
        {shortcutLabel}
      </span>
      <SharedTooltipTrigger
        render={
          <Button
            aria-label={label}
            className="[-webkit-app-region:no-drag]"
            onClick={() => {
              if (isMobile) setOpenMobile(false);
              openCommandPalette();
            }}
            size="compact"
            variant="ghost"
          />
        }
        label={shortcutLabel ? gt`Search and commands (${{ shortcut: shortcutLabel }})` : label}
        side="bottom"
      >
        <SearchIcon />
        {shortcutLabel && hintFits ? (
          // Never at phone width, where there is rarely a keyboard.
          <span className={`hidden md:inline ${HINT_CLASS}`} data-palette-shortcut-hint="">
            {shortcutLabel}
          </span>
        ) : null}
      </SharedTooltipTrigger>
    </div>
  );
}

/** The icon-only button's room in the sidebar's minimum width, so the button never wraps away. */
export function CommandPaletteTopbarButtonSpace() {
  return <div className="ml-2 w-7 shrink-0" />;
}
