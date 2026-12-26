import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useGT } from "gt-react";
import { MessagesSquareIcon } from "lucide-react";

import { ITEM_ICON_CLASS, type CommandPaletteActionItem } from "../components/CommandPalette.logic";
import { useThreadRouteTarget } from "../hooks/useThreadRouteTarget";
import { openForkPanel } from "./panels";

const NO_COMMANDS: ReadonlyArray<CommandPaletteActionItem> = [];

function useServerThreadRef(): ScopedThreadRef | null {
  const target = useThreadRouteTarget();
  return target?.kind === "server" ? target.threadRef : null;
}

export const commandOrder = 51;

/** Open agent room for the open thread; the tab starts, runs and closes the room (WI-4.01). */
export function useCommandItems(): ReadonlyArray<CommandPaletteActionItem> {
  const gt = useGT();
  const threadRef = useServerThreadRef();
  if (threadRef === null) return NO_COMMANDS;
  return [
    {
      kind: "action",
      value: "action:cmdeck-open-agent-room",
      searchTerms: ["agent room", "room", "channel", "specialist", "mention", "orchestrator"],
      title: gt`Open agent room`,
      description: gt`Talk to several threads from this one: @name reaches a specialist`,
      icon: <MessagesSquareIcon className={ITEM_ICON_CLASS} />,
      run: async () => openForkPanel(threadRef, "agent-room"),
    },
  ];
}
