import { useAtomValue } from "@effect/atom-react";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { AGENT_ROOM_POST_MAX_CHARS } from "@t3tools/contracts/fork";
import { msg, T, useGT } from "gt-react";
import { MessagesSquareIcon, RefreshCwIcon, XIcon } from "lucide-react";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useEffect, useState } from "react";

import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../components/ui/select";
import { Textarea } from "../components/ui/textarea";
import { useRightPanelStore } from "../rightPanelStore";
import { useQuietThreadShells } from "../state/entities";
import { useEnvironmentQuery } from "../state/query";
import { useAtomCommand } from "../state/use-atom-command";
import {
  agentRoomChanges,
  agentRoomQuery,
  bindAgentRoomSpecialist,
  closeAgentRoom,
  createAgentRoom,
  postToAgentRoom,
  unbindAgentRoomSpecialist,
} from "./agentRooms";
import {
  bindCandidates,
  isSpecialistName,
  roomRevision,
  suggestSpecialistName,
} from "./agentRooms.logic";

/**
 * The thread as an agent room (WI-4.01): its specialists, the messages the room forwarded, and a
 * composer. Every member-written text renders as a plain text node: a reply is data, not markup.
 */
export function AgentRoomPanel({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  const gt = useGT();
  const { environmentId, threadId } = threadRef;
  const canChange = useAtomValue(createAgentRoom.permissionAtom(environmentId));
  const create = useAtomCommand(createAgentRoom);
  const close = useAtomCommand(closeAgentRoom);
  const bind = useAtomCommand(bindAgentRoomSpecialist);
  const unbind = useAtomCommand(unbindAgentRoomSpecialist);
  const post = useAtomCommand(postToAgentRoom);
  const query = useEnvironmentQuery(agentRoomQuery({ environmentId, input: { threadId } }));
  const { refresh } = query;
  const room = query.data;
  const specialists = room?.specialists ?? [];
  const shells = useQuietThreadShells();
  const changes = useAtomValue(agentRoomChanges({ environmentId, input: { threadId } }));
  const revision = `${roomRevision(shells, threadRef, specialists)}#${AsyncResult.getOrElse(changes, () => 0)}`;

  const candidates = bindCandidates(shells, threadRef, specialists);
  const [candidateId, setCandidateId] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const candidate = candidates.find((shell) => shell.id === candidateId) ?? null;
  const titleOf = (id: ThreadId) => shells.find((shell) => shell.id === id)?.title ?? id;

  const run = async (action: () => Promise<{ readonly _tag: string }>) => {
    setBusy(true);
    const result = await action();
    setBusy(false);
    refresh();
    return result._tag === "Success";
  };

  const addSpecialist = async () => {
    if (candidate === null || !isSpecialistName(name)) return;
    const added = await run(() =>
      bind({
        environmentId,
        input: { threadId, name, specialistThreadId: candidate.id },
      }),
    );
    if (added) {
      setCandidateId(null);
      setName("");
    }
  };

  const send = async () => {
    const trimmed = text.trim();
    if (trimmed === "") return;
    if (await run(() => post({ environmentId, input: { threadId, text: trimmed } }))) setText("");
  };

  const authorLabel = (from: string) =>
    from === "user" ? gt`You` : from === "system" ? gt`Room` : `@${from}`;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <RefreshOnMount key={revision} refresh={refresh} />
      <div className="flex items-center gap-2 border-b px-3 py-2">
        <MessagesSquareIcon className="size-4 text-icon-muted" />
        <span className="min-w-0 flex-1 truncate font-medium text-sm">
          {room?.room ? <T>Agent room</T> : <T>Not a room</T>}
        </span>
        {canChange && room !== null ? (
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() =>
              void run(() =>
                room.room
                  ? close({ environmentId, input: { threadId } })
                  : create({ environmentId, input: { threadId } }),
              )
            }
          >
            {room.room ? <T>Close room</T> : <T>Start room</T>}
          </Button>
        ) : null}
        <Button size="icon-sm" variant="ghost" aria-label={gt`Refresh`} onClick={() => refresh()}>
          <RefreshCwIcon />
        </Button>
      </div>
      {query.error === null ? null : <p className="p-4 text-destructive text-sm">{query.error}</p>}
      {room !== null && !room.room ? (
        <p className="p-4 text-muted-foreground text-sm">
          <T>
            Start a room to talk to several threads from here. Messages without a name go to this
            thread, the orchestrator; @name sends one to the specialist thread bound under that
            name, and each reply comes back to the room.
          </T>
        </p>
      ) : null}
      {room?.room ? (
        <>
          <div className="space-y-2 border-b px-3 py-2 text-sm">
            <ul className="flex flex-wrap gap-1.5">
              <li className="rounded-md bg-muted px-2 py-0.5 text-xs">
                <T>@orchestrator (this thread)</T>
              </li>
              {specialists.map((specialist) => (
                <li
                  key={specialist.name}
                  className="flex min-w-0 items-center gap-1 rounded-md bg-muted px-2 py-0.5 text-xs"
                >
                  <button
                    type="button"
                    className="min-w-0 truncate hover:underline"
                    aria-label={gt`Open @${{ name: specialist.name }}: ${{ title: titleOf(specialist.threadId) }}`}
                    onClick={() =>
                      useRightPanelStore.getState().openThread(threadRef, specialist.threadId)
                    }
                  >
                    @{specialist.name}
                  </button>
                  {canChange ? (
                    <button
                      type="button"
                      aria-label={gt`Remove @${{ name: specialist.name }} from the room`}
                      disabled={busy}
                      onClick={() =>
                        void run(() =>
                          unbind({ environmentId, input: { threadId, name: specialist.name } }),
                        )
                      }
                    >
                      <XIcon className="size-3" />
                    </button>
                  ) : null}
                </li>
              ))}
            </ul>
            {canChange && candidates.length > 0 ? (
              <div className="flex flex-wrap items-center gap-1.5">
                <div className="min-w-40 flex-1">
                  <Select
                    value={candidateId}
                    onValueChange={(value) => {
                      if (typeof value !== "string") return;
                      setCandidateId(value);
                      const title = candidates.find((shell) => shell.id === value)?.title ?? "";
                      if (name === "") setName(suggestSpecialistName(title));
                    }}
                  >
                    <SelectTrigger size="sm" aria-label={gt`Thread to add`}>
                      <SelectValue>
                        {(value: string | null) =>
                          candidates.find((shell) => shell.id === value)?.title ??
                          gt`Add a specialist thread`
                        }
                      </SelectValue>
                    </SelectTrigger>
                    <SelectPopup>
                      {candidates.map((shell) => (
                        <SelectItem key={shell.id} value={shell.id}>
                          {shell.title}
                        </SelectItem>
                      ))}
                    </SelectPopup>
                  </Select>
                </div>
                <Input
                  size="sm"
                  className="w-32"
                  value={name}
                  aria-label={gt`Name in the room`}
                  placeholder={gt`name`}
                  onChange={(event) => setName(event.target.value.toLowerCase())}
                />
                <Button
                  size="sm"
                  disabled={busy || candidate === null || !isSpecialistName(name)}
                  onClick={() => void addSpecialist()}
                >
                  <T>Add</T>
                </Button>
              </div>
            ) : null}
          </div>
          <ul className="min-h-0 flex-1 space-y-2 overflow-y-auto overscroll-contain px-3 py-2">
            {room.messages.length === 0 ? (
              <li className="text-muted-foreground text-sm">
                <T>No messages yet.</T>
              </li>
            ) : null}
            {room.messages.map((message) => (
              <li key={message.id} className="space-y-0.5 text-sm">
                <div className="flex flex-wrap items-baseline gap-x-1.5 text-xs">
                  <span className="font-medium">{authorLabel(message.from)}</span>
                  {message.to.length === 0 ? null : (
                    <span className="text-muted-foreground">
                      {gt({
                        context: "who a room message was forwarded to",
                      })`to ${{ names: message.to.map((to) => `@${to}`).join(", ") }}`}
                    </span>
                  )}
                </div>
                <p
                  className={
                    message.from === "system"
                      ? "whitespace-pre-wrap break-words text-muted-foreground text-xs"
                      : "whitespace-pre-wrap break-words"
                  }
                >
                  {message.text}
                </p>
              </li>
            ))}
          </ul>
          {canChange ? (
            <div className="space-y-1.5 border-t px-3 py-2">
              <Textarea
                value={text}
                rows={2}
                maxLength={AGENT_ROOM_POST_MAX_CHARS}
                aria-label={gt`Message to the room`}
                placeholder={gt`Message the orchestrator, or start with @name for a specialist`}
                onChange={(event) => setText(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) void send();
                }}
              />
              <div className="flex justify-end">
                <Button size="sm" disabled={busy || text.trim() === ""} onClick={() => void send()}>
                  <T>Send</T>
                </Button>
              </div>
            </div>
          ) : null}
        </>
      ) : null}
    </div>
  );
}

/** Keyed by the members' run states, so the room is read again when a member starts or ends a turn. */
function RefreshOnMount({ refresh }: { readonly refresh: () => void }) {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the room gains messages on the server when a member's turn starts or ends; this reads it again then and when the tab opens
  useEffect(() => {
    refresh();
  }, [refresh]);
  return null;
}

export const panelTab = {
  id: "agent-room",
  order: 25,
  title: msg("Agent room"),
  icon: MessagesSquareIcon,
  shortcut: "A",
  Content: AgentRoomPanel,
} as const;
