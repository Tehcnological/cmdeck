import * as NodeVM from "node:vm";

import { describe, expect, it, vi } from "@effect/vitest";

import { SessionControl } from "../../preview/SessionControl.ts";
import {
  type PickElement,
  type PickScope,
  pickElementAtPoint,
  pickServerElement,
  screenshotClip,
} from "./ServerElementPick.ts";

// Ported from apps/desktop/src/preview/PickTarget.test.ts: each `elementsFromPoint` retargets the
// page's hits against the scope it is called on, like Blink does.
class FakeElement {
  shadowRoot: FakeScope | null = null;
  readonly label: string;
  readonly scope: FakeScope;

  constructor(label: string, scope: FakeScope) {
    this.label = label;
    this.scope = scope;
    scope.members.add(this);
  }
}

class FakeScope implements PickScope<FakeElement> {
  readonly members = new Set<FakeElement>();
  readonly host: FakeElement | null;
  private readonly page: FakePage;

  constructor(page: FakePage, host: FakeElement | null) {
    this.page = page;
    this.host = host;
  }

  contains(element: FakeElement): boolean {
    return this.members.has(element);
  }

  elementsFromPoint(): FakeElement[] {
    const elements: FakeElement[] = [];
    for (const hit of this.page.hits) {
      const element = this.retarget(hit);
      if (elements.at(-1) !== element) elements.push(element);
    }
    if (elements.at(-1) !== this.page.html) elements.push(this.page.html);
    return elements;
  }

  private retarget(target: FakeElement): FakeElement {
    let element = target;
    while (element.scope.host && !element.scope.encloses(this)) element = element.scope.host;
    return element;
  }

  // oxlint-disable-next-line no-unused-private-class-members -- `retarget` calls it on the host scope
  private encloses(scope: FakeScope): boolean {
    for (let current: FakeScope | null = scope; current; current = current.host?.scope ?? null) {
      if (current === this) return true;
    }
    return false;
  }
}

class FakePage {
  hits: FakeElement[] = [];
  readonly document = new FakeScope(this, null);
  readonly html = new FakeElement("html", this.document);
  readonly body = new FakeElement("body", this.document);

  attachShadow(host: FakeElement, mode: "open" | "closed"): FakeScope {
    const root = new FakeScope(this, host);
    if (mode === "open") host.shadowRoot = root;
    return root;
  }

  pick(): FakeElement | null {
    return pickElementAtPoint(
      this.document,
      0,
      0,
      (element) => element === this.html || element === this.body,
    );
  }
}

describe("pickElementAtPoint", () => {
  it("picks the element inside an open shadow root instead of its host", () => {
    const page = new FakePage();
    const host = new FakeElement("shadow-demo", page.document);
    const button = new FakeElement("button", page.attachShadow(host, "open"));
    page.hits = [button, host, page.body, page.html];
    expect(page.pick()?.label).toBe("button");
  });

  it("falls back to the host when the point misses its shadow content", () => {
    const page = new FakePage();
    const host = new FakeElement("shadow-demo", page.document);
    page.attachShadow(host, "open");
    page.hits = [host, page.body, page.html];
    expect(page.pick()?.label).toBe("shadow-demo");
  });

  it("keeps a closed shadow root opaque", () => {
    const page = new FakePage();
    const outerHost = new FakeElement("outer-host", page.document);
    const closedHost = new FakeElement("closed-host", page.attachShadow(outerHost, "open"));
    const secret = new FakeElement("secret", page.attachShadow(closedHost, "closed"));
    page.hits = [secret, closedHost, outerHost, page.body, page.html];
    expect(page.pick()?.label).toBe("closed-host");
  });

  it("finds nothing over the bare page", () => {
    const page = new FakePage();
    page.hits = [page.body, page.html];
    expect(page.pick()).toBeNull();
  });
});

describe("screenshotClip", () => {
  const viewport = { width: 800, height: 600 };

  it("moves a viewport rect into document coordinates", () => {
    expect(
      screenshotClip({ x: 10, y: 20, width: 100, height: 50 }, { x: 0, y: 400 }, viewport),
    ).toEqual({ x: 10, y: 420, width: 100, height: 50 });
  });

  it("keeps only the visible part of an element cut by the viewport", () => {
    expect(
      screenshotClip({ x: -50, y: 550, width: 200, height: 200 }, { x: 0, y: 0 }, viewport),
    ).toEqual({ x: 0, y: 550, width: 150, height: 50 });
  });

  it("refuses an element scrolled out of view", () => {
    expect(
      screenshotClip({ x: 0, y: 700, width: 100, height: 100 }, { x: 0, y: 0 }, viewport),
    ).toBeNull();
  });
});

const element = (
  fields: Partial<PickElement> & { readonly tagName: string },
  extra: Record<string, unknown> = {},
): PickElement =>
  Object.assign(
    {
      id: "",
      className: "",
      outerHTML: `<${fields.tagName.toLowerCase()}></${fields.tagName.toLowerCase()}>`,
      shadowRoot: null,
      parentElement: null,
      children: [],
      getBoundingClientRect: () => ({ x: 0, y: 0, width: 0, height: 0 }),
    },
    fields,
    extra,
  );

/** Runs the exact expression the server sends, in a fresh realm, then mimics `returnByValue`. */
const pageSession = (globals: Record<string, unknown>) => {
  const send = vi.fn(async (method: string, params: { expression?: string }) => {
    if (method === "Runtime.evaluate") {
      const value: unknown = NodeVM.runInNewContext(params.expression ?? "", { ...globals });
      return { result: { value: JSON.parse(JSON.stringify(value ?? null)) } };
    }
    if (method === "Page.captureScreenshot") return { data: "c2hvdA==" };
    if (method === "Page.getLayoutMetrics")
      return { cssLayoutViewport: { pageX: 0, pageY: 100, clientWidth: 800, clientHeight: 600 } };
    throw new Error(`unexpected ${method}`);
  });
  return { send } as unknown as Parameters<typeof pickServerElement>[0] & { send: typeof send };
};

const pageWith = (target: PickElement | null) => {
  const html = element({ tagName: "HTML" });
  const body = element({ tagName: "BODY", parentElement: html });
  return {
    html,
    body,
    globals: {
      document: {
        documentElement: html,
        body,
        title: " Demo ",
        elementsFromPoint: () => (target ? [target, body, html] : [body, html]),
        contains: () => true,
      },
      location: { href: "http://localhost:5173/" },
      getComputedStyle: () => ({
        getPropertyValue: (name: string) =>
          ({ display: "flex", color: "rgb(0, 0, 0)", margin: "0px" })[name] ?? "",
      }),
      CSS: { escape: (value: string) => value.replace(/:/g, "\\:") },
    },
  };
};

const lock = <A>(run: () => Promise<A>) => run();

describe("pickServerElement", () => {
  it("resolves the element, selector, component and a crop from the server page", async () => {
    const card = element({ tagName: "DIV", id: "main" });
    function SaveButton() {}
    const button = element(
      {
        tagName: "BUTTON",
        className: "btn primary extra",
        outerHTML: `<button class="btn primary extra">${"x".repeat(600)}</button>`,
        parentElement: card,
        getBoundingClientRect: () => ({ x: 10, y: 20, width: 100, height: 40 }),
      },
      { __reactFiber$abc: { type: "button", return: { type: SaveButton, return: null } } },
    );
    Object.assign(card, { children: [button] });
    const session = pageSession(pageWith(button).globals);

    const picked = await pickServerElement(session, { x: 15, y: 25, requestId: "pick-1" }, lock);
    expect(picked.requestId).toBe("pick-1");

    expect(picked.element).toMatchObject({
      pageUrl: "http://localhost:5173/",
      pageTitle: "Demo",
      tagName: "button",
      selector: "div#main > button.btn.primary",
      componentName: "SaveButton",
      source: null,
      stack: [],
      styles: "className: btn primary extra\n\ndisplay: flex;\ncolor: rgb(0, 0, 0);",
    });
    expect(picked.element?.htmlPreview).toHaveLength(500);
    expect(picked.rect).toEqual({ x: 10, y: 20, width: 100, height: 40 });
    expect(session.send).toHaveBeenCalledWith("Page.captureScreenshot", {
      format: "png",
      clip: { x: 10, y: 120, width: 100, height: 40, scale: 1 },
    });
    expect(picked.screenshot).toEqual({
      dataUrl: "data:image/png;base64,c2hvdA==",
      width: 100,
      height: 40,
      cropRect: { x: 10, y: 20, width: 100, height: 40 },
    });
  });

  it("answers with no element over the bare page and never captures", async () => {
    const session = pageSession(pageWith(null).globals);
    const picked = await pickServerElement(session, { x: 1, y: 1, requestId: "pick-1" }, lock);
    expect(picked).toEqual({
      _tag: "elementPicked",
      requestId: "pick-1",
      element: null,
      rect: null,
      screenshot: null,
    });
    expect(session.send).not.toHaveBeenCalledWith("Page.captureScreenshot", expect.anything());
  });

  it("keeps the element when the crop fails", async () => {
    const button = element({
      tagName: "BUTTON",
      getBoundingClientRect: () => ({ x: 0, y: 0, width: 10, height: 10 }),
    });
    const session = pageSession(pageWith(button).globals);
    const picked = await pickServerElement(session, { x: 1, y: 1 }, () =>
      Promise.reject(new Error("capture failed")),
    );
    expect(picked.element?.tagName).toBe("button");
    expect(picked.screenshot).toBeNull();
  });

  it("ignores page data that does not match the element shape", async () => {
    const send = vi.fn(async () => ({ result: { value: { tagName: 42 } } }));
    const picked = await pickServerElement({ send } as never, { x: 1, y: 1 }, lock);
    expect(picked.element).toBeNull();
  });

  it("bounds every string the page returns, since page script controls them", async () => {
    const huge = "x".repeat(100_000);
    const send = vi.fn(async (method: string) =>
      method === "Runtime.evaluate"
        ? {
            result: {
              value: {
                pageUrl: huge,
                pageTitle: huge,
                tagName: huge,
                selector: huge,
                htmlPreview: huge,
                componentName: huge,
                styles: huge,
                rect: { x: 0, y: 0, width: 0, height: 0 },
              },
            },
          }
        : { cssLayoutViewport: { pageX: 0, pageY: 0, clientWidth: 800, clientHeight: 600 } },
    );
    const picked = await pickServerElement(
      { send } as never,
      { x: 1, y: 1, requestId: huge },
      lock,
    );
    expect(picked.requestId).toBeNull();
    expect(JSON.stringify(picked).length).toBeLessThan(10_000);
    expect(picked.screenshot).toBeNull();
  });

  it("refuses points that are not numbers without touching the page", async () => {
    const send = vi.fn();
    const picked = await pickServerElement({ send } as never, { x: "1", y: 1 }, lock);
    expect(picked.element).toBeNull();
    expect(send).not.toHaveBeenCalled();
  });

  it("is refused while the agent holds the tab, like other viewer input", async () => {
    const control = new SessionControl("agent-session");
    const send = vi.fn();
    await expect(
      control.human("viewer", () => pickServerElement({ send } as never, { x: 1, y: 1 }, lock)),
    ).rejects.toMatchObject({ _tag: "BrowserControlInterrupted" });
    expect(send).not.toHaveBeenCalled();
  });
});
