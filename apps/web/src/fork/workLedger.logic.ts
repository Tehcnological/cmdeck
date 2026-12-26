import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { WorkItem, WorkItemState, WorkerStatus } from "@t3tools/contracts/fork";
import { isDelegatedAppThread } from "@t3tools/contracts/orchestrationV2";

export type BadgeTone = "secondary" | "info" | "success" | "warning" | "error" | "outline";

/** Worker threads still on an open item: the ones archiving the conductor offers to stop. */
export function openWorkerThreadIds(items: ReadonlyArray<WorkItem>): ReadonlyArray<ThreadId> {
  return [
    ...new Set(
      items.flatMap((item) =>
        item.state === "open" && item.workerThreadId !== null ? [item.workerThreadId] : [],
      ),
    ),
  ];
}

export function stateTone(state: WorkItemState): BadgeTone {
  switch (state) {
    case "open":
      return "outline";
    case "accepted":
      return "success";
    case "rejected":
      return "error";
    case "abandoned":
      return "secondary";
  }
}

export function statusTone(status: WorkerStatus): BadgeTone {
  switch (status) {
    case "progress":
      return "info";
    case "done":
      return "success";
    case "blocked":
      return "warning";
    case "question":
      return "warning";
  }
}

/** Open items first, then settled ones, each oldest first as the ledger returns them. */
export function orderForDisplay(items: ReadonlyArray<WorkItem>): ReadonlyArray<WorkItem> {
  return [
    ...items.filter((item) => item.state === "open"),
    ...items.filter((item) => item.state !== "open"),
  ];
}

export function artifactEntries(
  artifacts: WorkItem["artifacts"],
): ReadonlyArray<readonly [string, string]> {
  return Object.entries(artifacts).toSorted(([left], [right]) => left.localeCompare(right));
}

export type WorkLedgerCommandRow = "start-conductor" | "open-work-ledger";

/** What an empty ledger says. A delegated worker has no Start conductor button, so it is not told to start one. */
export function workLedgerEmptyHint(input: {
  readonly conductor: boolean;
  readonly delegated: boolean;
}): "conductor" | "worker" | "start-conductor" {
  if (input.conductor) return "conductor";
  return input.delegated ? "worker" : "start-conductor";
}

/** A delegated worker, which the server refuses as a conductor. */
export function isDelegatedShell(
  shell: Pick<EnvironmentThreadShell, "lineage" | "delegatedFrom"> | null,
): boolean {
  if (shell === null) return false;
  // The palette renders before a thread's shell has loaded in full; a partial one has no lineage.
  const lineage = shell.lineage as EnvironmentThreadShell["lineage"] | undefined;
  return lineage === undefined
    ? shell.delegatedFrom != null
    : isDelegatedAppThread({ lineage, delegatedFrom: shell.delegatedFrom ?? undefined });
}

/**
 * Palette rows for the open thread. Starting a conductor needs the environment's operate
 * permission, as the panel's button does; reading the ledger does not. A delegated worker cannot
 * conduct: the server refuses it.
 */
export function workLedgerCommandRows(input: {
  readonly hasThread: boolean;
  readonly canChangeConductor: boolean;
  readonly delegated: boolean;
}): ReadonlyArray<WorkLedgerCommandRow> {
  if (!input.hasThread) return [];
  return input.canChangeConductor && !input.delegated
    ? ["start-conductor", "open-work-ledger"]
    : ["open-work-ledger"];
}
