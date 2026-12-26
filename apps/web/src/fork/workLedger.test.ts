import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import { appAtomRegistry } from "../rpc/atomRegistry";
import { conductorChanges, noteConductorChanged } from "./workLedger";

describe("work ledger refresh", () => {
  it("starting a conductor from the palette ticks that thread's open ledger only", () => {
    const environmentId = EnvironmentId.make("environment-1");
    const started = ThreadId.make("thread-started");
    const other = ThreadId.make("thread-other");
    const release = [started, other].map((threadId) =>
      appAtomRegistry.mount(conductorChanges(environmentId, threadId)),
    );
    const before = appAtomRegistry.get(conductorChanges(environmentId, started));
    noteConductorChanged(scopeThreadRef(environmentId, started));
    expect(appAtomRegistry.get(conductorChanges(environmentId, started))).toBe(before + 1);
    expect(appAtomRegistry.get(conductorChanges(environmentId, other))).toBe(0);
    for (const unmount of release) unmount();
  });
});
