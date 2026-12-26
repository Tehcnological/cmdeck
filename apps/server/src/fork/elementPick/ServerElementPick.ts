// oxlint-disable effecttsgo/global-date, effecttsgo/global-timers -- Runs inside the server browser's Playwright callbacks, outside the Effect runtime.
import {
  type ServerElementPickResult,
  ServerElementPickResultSchema,
  SERVER_ELEMENT_PICK_HTML_MAX_CHARS,
  SERVER_ELEMENT_PICK_REQUEST_ID_MAX_CHARS,
} from "@t3tools/contracts/fork";
import * as Schema from "effect/Schema";
import type { CDPSession } from "playwright-core";

/** What the page hands back; every field is checked again on this side. */
export interface PickScope<E> {
  elementsFromPoint(x: number, y: number): ArrayLike<E>;
  contains(node: E): boolean;
}

export interface PickElement {
  readonly tagName: string;
  readonly id: string;
  readonly className: unknown;
  readonly outerHTML: string;
  readonly shadowRoot: PickScope<PickElement> | null;
  readonly parentElement: PickElement | null;
  readonly children: ArrayLike<PickElement>;
  getBoundingClientRect(): { x: number; y: number; width: number; height: number };
}

export interface PickPage {
  readonly document: PickScope<PickElement> & {
    readonly documentElement: unknown;
    readonly body: unknown;
  };
  readonly url: string;
  readonly title: string;
  readonly styleOf: (element: PickElement) => { getPropertyValue(name: string): string };
  readonly escape: (value: string) => string;
}

/**
 * Same rule as the desktop picker (`apps/desktop/src/preview/PickTarget.ts`): document hit-testing
 * retargets shadow content to its host, so descend into open roots and keep the host when the
 * root has nothing of its own there. Iterative so it serializes into the page as one function.
 */
export function pickElementAtPoint<E extends { readonly shadowRoot: PickScope<E> | null }>(
  scope: PickScope<E>,
  x: number,
  y: number,
  isExcluded: (element: E) => boolean,
): E | null {
  let found: E | null = null;
  let current: PickScope<E> | null = scope;
  while (current) {
    const within: PickScope<E> = current;
    current = null;
    for (const candidate of Array.from(within.elementsFromPoint(x, y))) {
      if (!within.contains(candidate) || isExcluded(candidate)) continue;
      found = candidate;
      current = candidate.shadowRoot;
      break;
    }
  }
  return found;
}

const STYLE_PROPERTIES = [
  "display",
  "position",
  "width",
  "height",
  "margin",
  "padding",
  "gap",
  "flex-direction",
  "justify-content",
  "align-items",
  "color",
  "background-color",
  "border",
  "border-radius",
  "font-family",
  "font-size",
  "font-weight",
  "line-height",
  "opacity",
];
const UNSET_STYLE_VALUES = ["", "none", "normal", "auto", "0px", "rgba(0, 0, 0, 0)", "1"];

/**
 * Runs in the page with its globals passed in, so it needs no closure and tests can call it with
 * fakes. Mirrors the fields the desktop picker reads through react-grab, without its source stack.
 */
function describeElementAtPoint(
  page: PickPage,
  pick: typeof pickElementAtPoint,
  x: number,
  y: number,
  limits: {
    readonly htmlMaxChars: number;
    readonly properties: ReadonlyArray<string>;
    readonly unset: ReadonlyArray<string>;
  },
) {
  const element = pick<PickElement>(
    page.document,
    x,
    y,
    (candidate) => candidate === page.document.documentElement || candidate === page.document.body,
  );
  if (!element) return null;
  const tagName = element.tagName.toLowerCase();
  const classes =
    typeof element.className === "string"
      ? element.className.trim().split(/\s+/).filter(Boolean)
      : [];
  const segments: Array<string> = [];
  for (
    let node: PickElement | null = element;
    node && segments.length < 5;
    node = node.parentElement
  ) {
    if (node === page.document.documentElement || node === page.document.body) break;
    const tag = node.tagName.toLowerCase();
    if (node.id) {
      segments.unshift(`${tag}#${page.escape(node.id)}`);
      break;
    }
    const nodeClasses =
      typeof node.className === "string" ? node.className.trim().split(/\s+/).filter(Boolean) : [];
    let segment =
      tag +
      nodeClasses
        .slice(0, 2)
        .map((name) => `.${page.escape(name)}`)
        .join("");
    const parent = node.parentElement;
    if (parent) {
      const same = Array.from(parent.children).filter(
        (sibling) => sibling.tagName === node!.tagName,
      );
      if (same.length > 1) segment += `:nth-of-type(${same.indexOf(node) + 1})`;
    }
    segments.unshift(segment);
  }
  let componentName: string | null = null;
  const fiberKey = Object.keys(element).find((key) => key.startsWith("__reactFiber$"));
  let fiber: unknown = fiberKey ? Reflect.get(element, fiberKey) : null;
  for (let steps = 0; fiber && typeof fiber === "object" && steps < 50 && !componentName; steps++) {
    const type: unknown = Reflect.get(fiber, "type");
    const named: unknown =
      typeof type === "function"
        ? type
        : typeof type === "object" && type
          ? (Reflect.get(type, "render") ?? Reflect.get(type, "type"))
          : null;
    const name =
      (typeof type === "object" && type ? Reflect.get(type, "displayName") : null) ??
      (typeof named === "function" ? (Reflect.get(named, "displayName") ?? named.name) : null);
    if (typeof name === "string" && name.length > 0) componentName = name;
    fiber = Reflect.get(fiber, "return");
  }
  const style = page.styleOf(element);
  const styleLines = limits.properties.flatMap((property) => {
    const value = style.getPropertyValue(property).trim();
    return limits.unset.includes(value) ? [] : [`${property}: ${value};`];
  });
  const rect = element.getBoundingClientRect();
  return {
    pageUrl: page.url,
    pageTitle: page.title.trim() || null,
    tagName,
    selector: segments.length > 0 ? segments.join(" > ") : null,
    htmlPreview: element.outerHTML.slice(0, limits.htmlMaxChars),
    componentName,
    styles: [classes.length > 0 ? `className: ${classes.join(" ")}` : "", styleLines.join("\n")]
      .filter(Boolean)
      .join("\n\n"),
    rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
  };
}

interface Rect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/**
 * CDP clips are document coordinates; the element rect is viewport coordinates. Keep only the
 * visible part so the crop matches what the viewer pointed at, or null when nothing shows.
 */
export function screenshotClip(
  rect: Rect,
  scroll: { readonly x: number; readonly y: number },
  viewport: { readonly width: number; readonly height: number },
): Rect | null {
  const left = Math.max(0, rect.x);
  const top = Math.max(0, rect.y);
  const right = Math.min(viewport.width, rect.x + rect.width);
  const bottom = Math.min(viewport.height, rect.y + rect.height);
  if (right - left < 1 || bottom - top < 1) return null;
  return { x: left + scroll.x, y: top + scroll.y, width: right - left, height: bottom - top };
}

const PICK_TIMEOUT_MS = 5_000;
// Crops past this area go as JPEG so one pick stays well under the viewer socket bound.
const PNG_MAX_AREA = 640 * 640;

const withTimeout = <A>(work: Promise<A>): Promise<A | null> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    work,
    new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), PICK_TIMEOUT_MS);
    }),
  ]).finally(() => clearTimeout(timer));
};

const PageDescription = Schema.Struct({
  pageUrl: Schema.String,
  pageTitle: Schema.NullOr(Schema.String),
  tagName: Schema.String,
  selector: Schema.NullOr(Schema.String),
  htmlPreview: Schema.String,
  componentName: Schema.NullOr(Schema.String),
  styles: Schema.String,
  rect: Schema.Struct({
    x: Schema.Finite,
    y: Schema.Finite,
    width: Schema.Finite,
    height: Schema.Finite,
  }),
});
const decodeDescription = Schema.decodeUnknownOption(PageDescription);
const encodeResult = Schema.encodeSync(ServerElementPickResultSchema);

const PAGE_GLOBALS =
  "({ document, url: location.href, title: document.title || '', styleOf: (element) => getComputedStyle(element), escape: (value) => CSS.escape(value) })";

/**
 * Resolves the element under a viewer's point in page CSS px. Callers run this inside the tab's
 * human control queue, so an agent-held tab refuses it like any other viewer input.
 */
export async function pickServerElement(
  session: Pick<CDPSession, "send">,
  message: { readonly x?: unknown; readonly y?: unknown; readonly requestId?: unknown },
  capture: <A>(run: () => Promise<A>) => Promise<A>,
): Promise<{ readonly _tag: "elementPicked" } & ServerElementPickResult> {
  const requestId =
    typeof message.requestId === "string" &&
    message.requestId.length <= SERVER_ELEMENT_PICK_REQUEST_ID_MAX_CHARS
      ? message.requestId
      : null;
  const none = {
    _tag: "elementPicked" as const,
    requestId,
    element: null,
    rect: null,
    screenshot: null,
  };
  const x = typeof message.x === "number" && Number.isFinite(message.x) ? message.x : null;
  const y = typeof message.y === "number" && Number.isFinite(message.y) ? message.y : null;
  if (x === null || y === null) return none;
  const limits = {
    htmlMaxChars: SERVER_ELEMENT_PICK_HTML_MAX_CHARS,
    properties: STYLE_PROPERTIES,
    unset: UNSET_STYLE_VALUES,
  };
  const evaluated = await withTimeout(
    session.send("Runtime.evaluate", {
      expression: `(${describeElementAtPoint.toString()})(${PAGE_GLOBALS}, ${pickElementAtPoint.toString()}, ${x}, ${y}, ${JSON.stringify(limits)})`,
      returnByValue: true,
    }),
  ).catch(() => null);
  const described = decodeDescription(evaluated?.result.value);
  if (described._tag === "None") return none;
  const { rect, ...page } = described.value;
  // Scroll and viewport come from CDP, not the page, so page script cannot steer the crop.
  const metrics = await withTimeout(session.send("Page.getLayoutMetrics")).catch(() => null);
  const layout = metrics?.cssLayoutViewport;
  const scroll = { x: layout?.pageX ?? 0, y: layout?.pageY ?? 0 };
  const clip = layout
    ? screenshotClip(rect, scroll, { width: layout.clientWidth, height: layout.clientHeight })
    : null;
  const format = clip && clip.width * clip.height > PNG_MAX_AREA ? "jpeg" : "png";
  const data = clip
    ? await capture(() =>
        withTimeout(
          session.send("Page.captureScreenshot", {
            format,
            ...(format === "jpeg" ? { quality: 85 } : {}),
            clip: { ...clip, scale: 1 },
          }),
        ),
      ).catch(() => null)
    : null;
  return {
    _tag: "elementPicked",
    ...encodeResult({
      requestId,
      element: {
        pageUrl: page.pageUrl.slice(0, 2048),
        pageTitle: page.pageTitle?.slice(0, 300) ?? null,
        tagName: page.tagName.slice(0, 64),
        selector: page.selector?.slice(0, 1000) ?? null,
        htmlPreview: page.htmlPreview.slice(0, SERVER_ELEMENT_PICK_HTML_MAX_CHARS),
        componentName: page.componentName?.slice(0, 200) ?? null,
        styles: page.styles.slice(0, 4000),
        source: null,
        stack: [],
        pickedAt: new Date().toISOString(),
      },
      rect,
      screenshot:
        data && clip
          ? {
              dataUrl: `data:image/${format};base64,${data.data}`,
              width: Math.round(clip.width),
              height: Math.round(clip.height),
              cropRect: { ...clip, x: clip.x - scroll.x, y: clip.y - scroll.y },
            }
          : null,
    }),
  };
}
