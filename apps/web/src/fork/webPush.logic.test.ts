import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import {
  applicationServerKey,
  isThisDeviceSubscribed,
  removeServiceWorker,
  webPushDeviceSupport,
} from "./webPush";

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

const PUBLIC_KEY =
  "BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8";
const ENVIRONMENT_A = EnvironmentId.make("env-a");
const ENVIRONMENT_B = EnvironmentId.make("env-b");

/** A browser holding our worker, registered for environment A, and a push subscription. */
function browserWithWorker(input: { readonly serverStatus: number; readonly key?: Uint8Array }) {
  const state = { unregistered: false, unsubscribed: false };
  const subscription = {
    endpoint: "https://fcm.googleapis.com/fcm/send/phone",
    options: { applicationServerKey: (input.key ?? applicationServerKey(PUBLIC_KEY)).buffer },
    toJSON: () => ({ endpoint: subscription.endpoint, keys: { p256dh: "p", auth: "a" } }),
    unsubscribe: async () => {
      state.unsubscribed = true;
      return true;
    },
  };
  const registration = {
    active: { scriptURL: "https://a.example/cmdeck-push-sw.js?environmentId=env-a" },
    pushManager: { getSubscription: async () => subscription },
    unregister: async () => {
      state.unregistered = true;
      return true;
    },
  };
  vi.stubGlobal("navigator", { serviceWorker: { getRegistration: async () => registration } });
  const fetch = vi.fn(async () => new Response(null, { status: input.serverStatus }));
  vi.stubGlobal("fetch", fetch);
  const requests = () =>
    fetch.mock.calls.map((call) => (call as unknown as [string, RequestInit])[1].method);
  return { state, requests };
}

describe("isThisDeviceSubscribed", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("hands the server the subscription the browser still holds before calling it subscribed", async () => {
    const browser = browserWithWorker({ serverStatus: 204 });
    await expect(
      isThisDeviceSubscribed({ environmentId: ENVIRONMENT_A, publicKey: PUBLIC_KEY }),
    ).resolves.toBe(true);
    expect(browser.requests()).toEqual(["POST"]);
  });

  it("is not subscribed when the server refuses the subscription", async () => {
    browserWithWorker({ serverStatus: 409 });
    await expect(
      isThisDeviceSubscribed({ environmentId: ENVIRONMENT_A, publicKey: PUBLIC_KEY }),
    ).resolves.toBe(false);
  });

  it("is not subscribed with a subscription made for other server keys", async () => {
    const browser = browserWithWorker({ serverStatus: 204, key: new Uint8Array(65) });
    await expect(
      isThisDeviceSubscribed({ environmentId: ENVIRONMENT_A, publicKey: PUBLIC_KEY }),
    ).resolves.toBe(false);
    expect(browser.requests()).toEqual([]);
  });
});

describe("removeServiceWorker", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("leaves this page's worker alone when another environment turns Web Push off", async () => {
    const browser = browserWithWorker({ serverStatus: 204 });
    await removeServiceWorker(ENVIRONMENT_B);
    expect(browser.state).toEqual({ unregistered: false, unsubscribed: false });
    expect(browser.requests()).toEqual([]);

    await removeServiceWorker(ENVIRONMENT_A);
    expect(browser.state).toEqual({ unregistered: true, unsubscribed: true });
    expect(browser.requests()).toEqual(["DELETE"]);
  });
});
