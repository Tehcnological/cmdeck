import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";

import { refreshForgottenThread } from "./memoryRpc";

const refreshed = vi.hoisted(() => [] as Array<unknown>);

vi.mock("../../connection/runtime", () => ({ connectionAtomRuntime: {} }));
vi.mock("../../rpc/atomRegistry", () => ({
  appAtomRegistry: { refresh: (atom: unknown) => refreshed.push(atom) },
}));
vi.mock("@t3tools/client-runtime/state/runtime", () => ({
  createEnvironmentRpcCommand: () => ({}),
  createEnvironmentRpcQueryAtomFamily:
    (_runtime: unknown, { label }: { label: string }) =>
    (target: { environmentId: string; input: { threadId: string } }) =>
      `${label}:${target.environmentId}:${target.input.threadId}`,
}));

it("refreshes the memory a forgotten thread's turns were given, not only its preview", () => {
  refreshForgottenThread(EnvironmentId.make("env"), ThreadId.make("thread"));
  expect(refreshed).toEqual([
    "environment-data:cmdeck:memory-preview-forget-thread:env:thread",
    "environment-data:cmdeck:memory-injections:env:thread",
  ]);
});
