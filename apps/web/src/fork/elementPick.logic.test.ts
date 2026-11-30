import { describe, expect, it, vi } from "vite-plus/test";

import {
  annotationFromServerPick,
  answersPendingPick,
  IDLE_SERVER_PICK,
  interceptElementPick,
  type ServerElementPickBinding,
  type ServerPickState,
  streamPointToPage,
  toggleServerPick,
} from "./elementPick.logic";

describe("streamPointToPage", () => {
  const viewport = { width: 1280, height: 800 };

  it("maps a pointer on a frame that fills its box", () => {
    expect(
      streamPointToPage(
        { x: 320, y: 200 },
        { left: 0, top: 0, width: 640, height: 400 },
        { width: 1280, height: 800 },
        viewport,
      ),
    ).toEqual({ x: 640, y: 400 });
  });

  it("cancels the viewer's pixel ratio carried by the frame size", () => {
    expect(
      streamPointToPage(
        { x: 110, y: 60 },
        { left: 10, top: 10, width: 640, height: 400 },
        { width: 2560, height: 1600 },
        viewport,
      ),
    ).toEqual({ x: 200, y: 100 });
  });

  it("skips the side bars of a frame letterboxed into a wide box", () => {
    // A 1280x800 frame in a 1000x400 box draws at 640x400, leaving 180 px bars each side.
    const box = { left: 0, top: 0, width: 1000, height: 400 };
    expect(streamPointToPage({ x: 180, y: 0 }, box, viewport, viewport)).toEqual({ x: 0, y: 0 });
    expect(streamPointToPage({ x: 820, y: 400 }, box, viewport, viewport)).toEqual({
      x: 1280,
      y: 800,
    });
    expect(streamPointToPage({ x: 100, y: 200 }, box, viewport, viewport)).toBeNull();
  });

  it("skips the top and bottom bars of a phone-width box", () => {
    // 390 px wide: the frame draws 390x243.75, centred in an 844 px tall box.
    const box = { left: 0, top: 0, width: 390, height: 844 };
    const top = (844 - 243.75) / 2;
    expect(streamPointToPage({ x: 195, y: top + 121.875 }, box, viewport, viewport)).toEqual({
      x: 640,
      y: 400,
    });
    expect(streamPointToPage({ x: 195, y: 10 }, box, viewport, viewport)).toBeNull();
  });

  it("refuses an empty canvas or viewport", () => {
    const box = { left: 0, top: 0, width: 640, height: 400 };
    expect(streamPointToPage({ x: 1, y: 1 }, box, { width: 0, height: 0 }, viewport)).toBeNull();
    expect(streamPointToPage({ x: 1, y: 1 }, box, viewport, { width: 0, height: 800 })).toBeNull();
  });
});

describe("interceptElementPick", () => {
  const canvas = {
    width: 1280,
    height: 800,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 640, height: 400 }),
  };
  const viewport = { width: 1280, height: 800 };
  const pointer = (
    type: string,
    overrides: Partial<{ isPrimary: boolean; button: number }> = {},
  ) => ({
    type,
    isPrimary: true,
    button: 0,
    clientX: 100,
    clientY: 50,
    preventDefault: vi.fn(),
    ...overrides,
  });
  const binding = (state: Partial<ServerElementPickBinding> = {}): ServerElementPickBinding => ({
    active: true,
    pending: false,
    onPicking: vi.fn(() => "pick-1"),
    onResult: vi.fn(),
    ...state,
  });

  it("leaves input alone when the picker is off", () => {
    const send = vi.fn();
    expect(interceptElementPick(pointer("pointerdown"), undefined, canvas, viewport, send)).toBe(
      false,
    );
    expect(
      interceptElementPick(
        pointer("pointerdown"),
        binding({ active: false }),
        canvas,
        viewport,
        send,
      ),
    ).toBe(false);
    expect(send).not.toHaveBeenCalled();
  });

  it("turns an armed primary press into a pick in page coordinates", () => {
    const send = vi.fn();
    const armed = binding();
    expect(interceptElementPick(pointer("pointerdown"), armed, canvas, viewport, send)).toBe(true);
    expect(send).toHaveBeenCalledWith({ type: "pickElement", x: 200, y: 100, requestId: "pick-1" });
    expect(armed.onPicking).toHaveBeenCalledOnce();
  });

  it("keeps the rest of the gesture and other buttons from the page", () => {
    const send = vi.fn();
    for (const event of [
      pointer("pointermove"),
      pointer("pointerup"),
      pointer("pointerdown", { button: 2 }),
      pointer("pointerdown", { isPrimary: false }),
    ]) {
      expect(interceptElementPick(event, binding(), canvas, viewport, send)).toBe(true);
      expect(event.preventDefault).toHaveBeenCalled();
    }
    expect(
      interceptElementPick(
        pointer("pointerdown"),
        binding({ active: false, pending: true }),
        canvas,
        viewport,
        send,
      ),
    ).toBe(true);
    expect(send).not.toHaveBeenCalled();
  });
});

describe("server pick state", () => {
  const pendingPick = (requestId: string): ServerPickState => ({
    armedTab: null,
    pending: { tabKey: "tab-1", requestId },
  });
  const reply = (requestId: string | null) => ({
    type: "elementPicked",
    requestId,
    element: null,
    rect: null,
    screenshot: null,
  });

  it("arms an idle tab and disarms an armed one", () => {
    const armed = toggleServerPick(IDLE_SERVER_PICK, "tab-1");
    expect(armed).toEqual({ armedTab: "tab-1", pending: null });
    expect(toggleServerPick(armed, "tab-1")).toEqual(IDLE_SERVER_PICK);
  });

  it("cancels a pending pick instead of arming the next click", () => {
    const cancelled = toggleServerPick(pendingPick("pick-1"), "tab-1");
    expect(cancelled).toEqual(IDLE_SERVER_PICK);
    expect(answersPendingPick(cancelled, reply("pick-1"))).toBe(false);
  });

  it("drops a late reply to an earlier pick while a newer one waits", () => {
    const newer = pendingPick("pick-2");
    expect(answersPendingPick(newer, reply("pick-1"))).toBe(false);
    expect(answersPendingPick(newer, reply(null))).toBe(false);
    expect(answersPendingPick(newer, reply("pick-2"))).toBe(true);
  });

  it("still takes a reply from a server that predates request ids", () => {
    expect(answersPendingPick(pendingPick("pick-1"), { type: "elementPicked" })).toBe(true);
    expect(answersPendingPick(IDLE_SERVER_PICK, { type: "elementPicked" })).toBe(false);
  });
});

describe("annotationFromServerPick", () => {
  const element = {
    pageUrl: "http://localhost:5173/",
    pageTitle: "Demo",
    tagName: "button",
    selector: "button.btn",
    htmlPreview: "<button>Save</button>",
    componentName: "SaveButton",
    source: null,
    stack: [],
    styles: "display: flex;",
    pickedAt: "2026-11-28T00:00:00.000Z",
  };
  const rect = { x: 1, y: 2, width: 30, height: 10 };

  it("builds the desktop picker's annotation shape from the socket message", () => {
    const screenshot = {
      dataUrl: "data:image/png;base64,AA==",
      width: 30,
      height: 10,
      cropRect: rect,
    };
    expect(
      annotationFromServerPick(
        { type: "elementPicked", requestId: "r", element, rect, screenshot },
        "pick-1",
      ),
    ).toEqual({
      id: "pick-1",
      pageUrl: element.pageUrl,
      pageTitle: "Demo",
      comment: "",
      elements: [{ id: "pick-1", element, rect }],
      regions: [],
      strokes: [],
      styleChanges: [],
      screenshot,
      createdAt: element.pickedAt,
    });
  });

  it("returns null for an empty pick or a malformed message", () => {
    expect(
      annotationFromServerPick(
        { type: "elementPicked", requestId: "r", element: null, rect: null, screenshot: null },
        "a",
      ),
    ).toBeNull();
    expect(
      annotationFromServerPick(
        { type: "elementPicked", requestId: "r", element: { tagName: 1 } },
        "a",
      ),
    ).toBeNull();
  });
});
