import { describe, expect, it } from "vite-plus/test";

import { applicationServerKey, webPushDeviceSupport } from "./webPush";

describe("webPushDeviceSupport", () => {
  const browser = {
    isElectron: false,
    servesThisPage: true,
    isSecureContext: true,
    hasServiceWorker: true,
    hasPushManager: true,
  };

  it("lets a secure browser on the environment's own address subscribe", () => {
    expect(webPushDeviceSupport(browser)).toBe("supported");
  });

  it("never registers a worker in the desktop app", () => {
    expect(webPushDeviceSupport({ ...browser, isElectron: true })).toBe("desktop");
  });

  it("refuses an environment the page is not served from", () => {
    expect(webPushDeviceSupport({ ...browser, servesThisPage: false })).toBe("other-environment");
  });

  it("explains a browser without the Push API, such as Safari outside a Home Screen app", () => {
    expect(webPushDeviceSupport({ ...browser, hasPushManager: false })).toBe("unsupported");
    expect(webPushDeviceSupport({ ...browser, hasServiceWorker: false })).toBe("unsupported");
    expect(webPushDeviceSupport({ ...browser, isSecureContext: false })).toBe("unsupported");
  });
});

describe("applicationServerKey", () => {
  it("decodes the server's unpadded base64url key", () => {
    const key =
      "BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8";
    const bytes = applicationServerKey(key);
    expect(bytes).toHaveLength(65);
    expect(bytes[0]).toBe(4);
    expect(
      btoa(String.fromCharCode(...bytes))
        .replaceAll("+", "-")
        .replaceAll("/", "_")
        .replace(/=+$/, ""),
    ).toBe(key);
  });
});
