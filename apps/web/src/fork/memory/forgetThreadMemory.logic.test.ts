import { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { MemoryItem } from "@t3tools/contracts/fork";
import { describe, expect, it } from "vite-plus/test";

import {
  buildThreadActionMenuItems,
  type ThreadActionMenuState,
} from "../../components/threadActionMenu.logic";
import { blockedByParent, forgetAction } from "./forgetThreadMemory.logic";

const threadId = ThreadId.make("thread-a");
const parentId = ThreadId.make("thread-parent");
const item: MemoryItem = {
  id: "item-1",
  scope: "global",
  kind: "fact",
  content: "The staging token is in the vault",
  provenance: "user_explicit",
  status: "active",
  originThreadId: threadId,
  createdAt: "2026-11-28T00:00:00.000Z",
  updatedAt: "2026-11-28T00:00:00.000Z",
};
const block = (id: ThreadId) => ({
  threadId: id,
  blockedAt: "2026-11-28T00:00:00.000Z",
  forgottenCount: 1,
});

describe("forgetAction", () => {
  it("deletes what the thread taught", () => {
    expect(forgetAction({ items: [item], block: null }, threadId)).toEqual({
      kind: "delete",
      count: 1,
    });
  });

  it("still blocks a thread that taught nothing, unless it is blocked already", () => {
    expect(forgetAction({ items: [], block: null }, threadId)).toEqual({ kind: "block" });
    expect(forgetAction({ items: [], block: block(threadId) }, threadId)).toEqual({
      kind: "none",
    });
    // A parent's block is not this thread's own: blocking it here is still possible.
    expect(forgetAction({ items: [], block: block(parentId) }, threadId)).toEqual({
      kind: "block",
    });
  });
});

describe("blockedByParent", () => {
  it("is true only for a block a parent thread carries", () => {
    expect(blockedByParent({ items: [], block: null }, threadId)).toBe(false);
    expect(blockedByParent({ items: [], block: block(threadId) }, threadId)).toBe(false);
    expect(blockedByParent({ items: [], block: block(parentId) }, threadId)).toBe(true);
  });
});

describe("thread menu", () => {
  const state: ThreadActionMenuState = {
    canOperate: false,
    branch: null,
    isPinned: false,
    isSettled: false,
    autoSettleEnabled: true,
    isSnoozed: false,
    canSnoozeNow: true,
    isRegeneratingTitle: false,
    isRunning: false,
    hasCompletedRun: true,
    supports: {
      settlement: true,
      autoSettleOptOut: true,
      snooze: true,
      pinning: true,
      titleRegeneration: true,
    },
    snoozePresets: [],
  };
  const forgetItem = (menuState: ThreadActionMenuState) =>
    buildThreadActionMenuItems(menuState).find((entry) => entry.id === "forget-memory");

  it("offers forgetting only while memory is on", () => {
    expect(forgetItem(state)).toBeUndefined();
    expect(forgetItem({ ...state, canForgetMemory: true })).toMatchObject({
      label: "Forget memories from this thread…",
    });
  });

  it("lets a read-only client open the preview; the delete checks its own permission", () => {
    expect(forgetItem({ ...state, canForgetMemory: true })?.disabled).not.toBe(true);
  });
});
