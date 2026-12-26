import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { expect, it, vi } from "vite-plus/test";

import {
  latestRunKey,
  refreshThreadMemory,
  threadMemoryInjections,
  threadMemoryMode,
} from "./memoryRpc";

const refreshed = vi.hoisted(() => [] as Array<unknown>);

vi.mock("../../connection/runtime", () => ({ connectionAtomRuntime: {} }));
vi.mock("../../state/threads", () => ({ environmentThreadShells: {} }));
vi.mock("../../rpc/atomRegistry", () => ({
  appAtomRegistry: { refresh: (atom: unknown) => refreshed.push(atom) },
}));
vi.mock("@t3tools/client-runtime/state/runtime", () => ({
  createEnvironmentRpcCommand: () => ({}),
  createEnvironmentRpcQueryAtomFamily: (
    _runtime: unknown,
    options: { label: string; refreshTrigger?: unknown },
  ) =>
    Object.assign(
      (target: { environmentId: string; input: { threadId: string } }) =>
        `${options.label}:${target.environmentId}:${target.input.threadId}`,
      { options },
    ),
}));

it("refreshes the memory a thread's turns were given, not only its preview", () => {
  refreshThreadMemory(EnvironmentId.make("env"), ThreadId.make("thread"));
  expect(refreshed).toEqual([
    "environment-data:cmdeck:memory-preview-forget-thread:env:thread",
    "environment-data:cmdeck:memory-injections:env:thread",
  ]);
});

it("reads the memory panel and mode chip again when a run starts or ends, not while it streams", () => {
  for (const query of [threadMemoryInjections, threadMemoryMode]) {
    expect(
      (query as unknown as { options: { refreshTrigger?: unknown } }).options.refreshTrigger,
    ).toBeTypeOf("function");
  }
  const shell = (runId: string, status: string) =>
    ({ latestRun: { runId, status, startedAt: "t" } }) as never;
  expect(latestRunKey(null)).toBeNull();
  expect(latestRunKey({ latestRun: null } as never)).toBeNull();
  expect(latestRunKey(shell("run-1", "running"))).toBe(latestRunKey(shell("run-1", "running")));
  expect(latestRunKey(shell("run-1", "running"))).not.toBe(
    latestRunKey(shell("run-1", "completed")),
  );
  expect(latestRunKey(shell("run-1", "completed"))).not.toBe(
    latestRunKey(shell("run-2", "running")),
  );
});
