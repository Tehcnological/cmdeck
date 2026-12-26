import { ScheduledTaskId } from "@t3tools/contracts/baseSchemas";
import type { ScheduledTaskCheckState } from "@t3tools/contracts/fork";
import * as Effect from "effect/Effect";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { describe, expect, it } from "vite-plus/test";

import {
  checkDraftFrom,
  checkFromDraft,
  checkStatus,
  draftMatches,
  readCurrentCheck,
} from "./scheduledTaskCheck.logic";

const stored: ScheduledTaskCheckState = {
  taskId: ScheduledTaskId.make("scheduled-task:a"),
  interpreter: "node",
  script: "process.exit(10)",
  timeoutSeconds: 60,
  reportOnly: false,
  sha256: "abc",
  approved: false,
};

describe("checkStatus", () => {
  it("tells none, approved and waiting apart", () => {
    expect(checkStatus(undefined)).toBe("none");
    expect(checkStatus(stored)).toBe("pending");
    expect(checkStatus({ ...stored, approved: true })).toBe("approved");
  });
});

describe("checkFromDraft", () => {
  it("saves a filled draft with its timeout as a number", () => {
    expect(checkFromDraft({ ...checkDraftFrom(stored), timeoutSeconds: " 90 " })).toEqual({
      check: {
        interpreter: "node",
        script: "process.exit(10)",
        timeoutSeconds: 90,
        reportOnly: false,
      },
    });
  });

  it("refuses an empty script, an overlong one, and a timeout out of range", () => {
    const draft = checkDraftFrom(undefined);
    expect(checkFromDraft(draft)).toEqual({ problem: "empty" });
    expect(checkFromDraft({ ...draft, script: "x".repeat(20_001) })).toEqual({
      problem: "tooLong",
    });
    for (const timeoutSeconds of ["4", "1801", "1.5", "soon"]) {
      expect(checkFromDraft({ ...draft, script: "exit 10", timeoutSeconds })).toEqual({
        problem: "timeout",
      });
    }
  });
});

describe("draftMatches", () => {
  it("is true only while the draft shows the stored check, so the dialog approves what was read", () => {
    const draft = checkDraftFrom(stored);
    expect(draftMatches(draft, stored)).toBe(true);
    expect(draftMatches({ ...draft, script: `${draft.script};` }, stored)).toBe(false);
    expect(draftMatches({ ...draft, interpreter: "bash" }, stored)).toBe(false);
    expect(draftMatches(draft, undefined)).toBe(false);
  });
});

describe("readCurrentCheck", () => {
  it("reads the server again, so the editor opens on a check added after the list loaded", async () => {
    let server: ReadonlyArray<ScheduledTaskCheckState> = [];
    const registry = AtomRegistry.make();
    const list = Atom.make(Effect.sync(() => ({ checks: server })));
    const unmount = registry.mount(list);
    expect(AsyncResult.getOrThrow(registry.get(list)).checks).toEqual([]);

    server = [stored];
    expect(await readCurrentCheck(registry, list, stored.taskId)).toEqual(stored);
    expect(await readCurrentCheck(registry, list, ScheduledTaskId.make("scheduled-task:b"))).toBe(
      undefined,
    );
    unmount();
  });

  it("answers null when the read fails, so the caller falls back to what it has", async () => {
    const registry = AtomRegistry.make();
    const list = Atom.make(Effect.fail("offline"));
    expect(await readCurrentCheck(registry, list, stored.taskId)).toBe(null);
  });
});
