import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import {
  AGENT_ROOM_NAME_PATTERN,
  AGENT_ROOM_ORCHESTRATOR_NAME,
  type AgentRoomSpecialist,
} from "@t3tools/contracts/fork";

type Shell = Pick<
  EnvironmentThreadShell,
  | "environmentId"
  | "id"
  | "projectId"
  | "title"
  | "archivedAt"
  | "runtime"
  | "latestRun"
  | "lineage"
>;

/** The members' run states, so the room is read again when any of them starts or finishes. */
export function roomRevision(
  shells: ReadonlyArray<Shell>,
  room: ScopedThreadRef,
  specialists: ReadonlyArray<AgentRoomSpecialist>,
): string {
  const ids = new Set<string>([room.threadId, ...specialists.map((s) => s.threadId)]);
  return shells
    .filter((shell) => shell.environmentId === room.environmentId && ids.has(shell.id))
    .map(
      (shell) =>
        `${shell.id}:${shell.runtime?.status ?? "idle"}:${shell.runtime?.activeRunId ?? ""}:${shell.latestRun?.runId ?? ""}`,
    )
    .toSorted()
    .join("|");
}

/** Threads of the room's project that may join it: open, not side chats, not in it already. */
export function bindCandidates(
  shells: ReadonlyArray<Shell>,
  room: ScopedThreadRef,
  specialists: ReadonlyArray<AgentRoomSpecialist>,
): ReadonlyArray<Shell> {
  const roomShell = shells.find(
    (shell) => shell.environmentId === room.environmentId && shell.id === room.threadId,
  );
  if (roomShell === undefined) return [];
  const bound = new Set<string>(specialists.map((specialist) => specialist.threadId));
  return shells.filter(
    (shell) =>
      shell.environmentId === room.environmentId &&
      shell.projectId === roomShell.projectId &&
      shell.id !== room.threadId &&
      shell.archivedAt === null &&
      shell.lineage.sideChat !== true &&
      !bound.has(shell.id),
  );
}

/** A name the user may give a specialist, as the server checks it. */
export function isSpecialistName(name: string): boolean {
  return AGENT_ROOM_NAME_PATTERN.test(name) && name !== AGENT_ROOM_ORCHESTRATOR_NAME;
}

/** A starting name from the thread title: its first word, lowercased, when that is a valid name. */
export function suggestSpecialistName(title: string): string {
  const word =
    title
      .toLowerCase()
      .match(/[a-z][a-z0-9_-]*/u)?.[0]
      ?.slice(0, 32) ?? "";
  return isSpecialistName(word) ? word : "";
}
