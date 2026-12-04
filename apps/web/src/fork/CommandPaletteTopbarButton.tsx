import { useAtomValue } from "@effect/atom-react";
import { useGT } from "gt-react";
import { SearchIcon } from "lucide-react";

import { openCommandPalette } from "~/commandPaletteBus";
import { Button } from "~/components/ui/button";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { useSidebarMobile } from "~/components/ui/sidebar";
import { shortcutLabelForCommand } from "~/keybindings";
import { primaryServerKeybindingsAtom } from "~/state/server";

/** Opens the command palette from the top bar, so people who don't know the shortcut find it. */
export function CommandPaletteTopbarButton() {
  const gt = useGT();
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const shortcutLabel = shortcutLabelForCommand(keybindings, "commandPalette.toggle");
  const label = gt`Search and commands`;
  return (
    // The hint shows only when the header has room for it, and never at phone width.
    <div className="@container ml-auto flex min-w-7 flex-1 justify-end">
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
        {shortcutLabel ? (
          // Plain text, not a Kbd chip: the chip's padding pushes Ctrl+K past the room left
          // beside back/forward at the default desktop sidebar width. A long binding truncates.
          <span className="hidden max-w-[calc(100cqw-2rem)] truncate font-normal text-muted-foreground md:@[4rem]:inline">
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
