import { useAtomValue } from "@effect/atom-react";
import { useGT } from "gt-react";
import { SearchIcon } from "lucide-react";

import { openCommandPalette } from "~/commandPaletteBus";
import { Button } from "~/components/ui/button";
import { Kbd } from "~/components/ui/kbd";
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
          <span className="hidden md:@[5rem]:inline-flex" data-palette-shortcut-hint="">
            <Kbd>{shortcutLabel}</Kbd>
          </span>
        ) : null}
      </SharedTooltipTrigger>
    </div>
  );
}
