import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { WorkItem } from "@t3tools/contracts/fork";
import { describe, expect, it } from "vite-plus/test";

import {
  artifactEntries,
  isDelegatedShell,
  openWorkerThreadIds,
  orderForDisplay,
  workLedgerCommandRows,
  workLedgerEmptyHint,
} from "./workLedger.logic";

const item = (overrides: Partial<WorkItem>): WorkItem => ({
  id: "it_00000001",
  conductorThreadId: ThreadId.make("conductor"),
  workerThreadId: null,
  title: "Fix the flaky test",
  acceptance: "CI is green",
  state: "open",
  decision: null,
  status: null,
  summary: null,
  artifacts: {},
  pr: null,
  reportedAt: null,
  createdAt: "2026-11-27T10:00:00.000Z",
  updatedAt: "2026-11-27T10:00:00.000Z",
  ...overrides,
});

describe("work ledger panel logic", () => {
  it("offers to stop only workers still on open items, once each", () => {
    const worker = ThreadId.make("worker-1");
    const items = [
      item({ id: "it_00000001", workerThreadId: worker }),
      item({ id: "it_00000002", workerThreadId: worker, state: "accepted" }),
      item({ id: "it_00000003", workerThreadId: ThreadId.make("worker-2"), state: "abandoned" }),
      item({ id: "it_00000004" }),
    ];
    expect(openWorkerThreadIds(items)).toEqual([worker]);
    expect(openWorkerThreadIds([])).toEqual([]);
  });

  it("lists open items before settled ones", () => {
    const ordered = orderForDisplay([
      item({ id: "it_00000001", state: "accepted" }),
      item({ id: "it_00000002" }),
      item({ id: "it_00000003", state: "rejected" }),
    ]);
    expect(ordered.map((entry) => entry.id)).toEqual(["it_00000002", "it_00000001", "it_00000003"]);
  });

  it("offers Start conductor only with permission to change the conductor role", () => {
    const rows = (hasThread: boolean, canChangeConductor: boolean, delegated = false) =>
      workLedgerCommandRows({ hasThread, canChangeConductor, delegated });
    expect(rows(true, true)).toEqual(["start-conductor", "open-work-ledger"]);
    expect(rows(true, false)).toEqual(["open-work-ledger"]);
    expect(rows(false, true)).toEqual([]);
  });

  it("does not offer Start conductor on a delegated worker thread", () => {
    const lineage = (relationshipToParent: "fork" | "subagent" | null) => ({
      rootThreadId: ThreadId.make("conductor"),
      parentThreadId: relationshipToParent === null ? null : ThreadId.make("conductor"),
      relationshipToParent,
    });
    expect(isDelegatedShell({ lineage: lineage("subagent"), delegatedFrom: null })).toBe(true);
    expect(isDelegatedShell({ lineage: lineage("fork"), delegatedFrom: null })).toBe(false);
    expect(
      isDelegatedShell({
        lineage: lineage(null),
        delegatedFrom: {
          environmentId: EnvironmentId.make("environment-2"),
          threadId: ThreadId.make("remote-conductor"),
          title: "Remote conductor",
        },
      }),
    ).toBe(true);
    expect(isDelegatedShell(null)).toBe(false);
    // A partial shell (no lineage yet) must not throw while the palette renders.
    expect(
      isDelegatedShell({ delegatedFrom: null } as unknown as Parameters<
        typeof isDelegatedShell
      >[0]),
    ).toBe(false);
    expect(
      workLedgerCommandRows({ hasThread: true, canChangeConductor: true, delegated: true }),
    ).toEqual(["open-work-ledger"]);
  });

  it("tells a delegated worker's empty ledger nothing about starting a conductor", () => {
    expect(workLedgerEmptyHint({ conductor: false, delegated: true })).toBe("worker");
    expect(workLedgerEmptyHint({ conductor: false, delegated: false })).toBe("start-conductor");
    expect(workLedgerEmptyHint({ conductor: true, delegated: false })).toBe("conductor");
  });

  it("sorts artifacts by key", () => {
    expect(artifactEntries({ path: "a.ts", branch: "fix/x" })).toEqual([
      ["branch", "fix/x"],
      ["path", "a.ts"],
    ]);
  });
});
