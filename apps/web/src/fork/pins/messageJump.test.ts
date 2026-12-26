import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, MessageId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import { selectThreadRightPanelState, useRightPanelStore } from "../../rightPanelStore";
import { jumpToPinnedMessage } from "./messageJump";

const threadRef = scopeThreadRef(EnvironmentId.make("env-pins"), ThreadId.make("thread-pins"));
const panel = () =>
  selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, threadRef);

beforeEach(() => {
  useRightPanelStore.setState({
    byThreadKey: {},
    threadPanelVisibilityByThreadKey: {},
    userActionRevisionByThreadKey: {},
    closeRevisionByThreadKey: {},
  });
  useRightPanelStore.getState().toggleVisibility(threadRef);
  useRightPanelStore.getState().setMaximized(threadRef, true);
});

describe("jumpToPinnedMessage", () => {
  it("restores a maximized panel so the chat column can show the message", () => {
    jumpToPinnedMessage(threadRef, MessageId.make("message-1"), false);
    expect(panel().maximized).toBeUndefined();
    expect(panel().isOpen).toBe(true);
  });

  it("closes the panel when it is a sheet over the chat", () => {
    jumpToPinnedMessage(threadRef, MessageId.make("message-1"), true);
    expect(panel().maximized).toBeUndefined();
    expect(panel().isOpen).toBe(false);
  });
});
