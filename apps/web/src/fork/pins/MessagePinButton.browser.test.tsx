import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, MessageId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Atom from "effect/reactivity/Atom";
import { expect, it, vi } from "vite-plus/test";

const canPin = Atom.make(false);
const pinsRead = vi.fn();

vi.mock(import("./pinsRpc"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    pinMessage: { ...actual.pinMessage, permissionAtom: () => canPin } as never,
    threadMessagePins: ((key: unknown) => {
      pinsRead(key);
      return actual.threadMessagePins(key as never);
    }) as never,
  };
});

import { render } from "../../../test/render";
import { MessagePinButton } from "./MessagePinButton";

it("does not load the thread's pins for a client that cannot pin", async () => {
  await using screen = await render(
    <MessagePinButton
      threadRef={scopeThreadRef(EnvironmentId.make("env-pins"), ThreadId.make("thread-pins"))}
      messageId={MessageId.make("message-1")}
      text="hello"
    />,
    { router: false },
  );

  expect(screen.container.querySelector("button")).toBeNull();
  expect(pinsRead).not.toHaveBeenCalled();
});
