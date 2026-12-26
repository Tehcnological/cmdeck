import { createEnvironmentRpcQueryAtomFamily } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { CMDECK_WS_METHODS, WEB_PUSH_SUBSCRIPTION_PATH } from "@t3tools/contracts/fork";
import * as AsyncResult from "effect/reactivity/AsyncResult";

import { connectionAtomRuntime } from "../connection/runtime";
import { resolvePrimaryEnvironmentHttpUrl } from "../environments/primary/target";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { primaryEnvironmentIdAtom } from "../state/primaryEnvironment";

/** Fork-only (WI-3.11): Web Push for the PWA. The worker lives in `public/`. */
const SERVICE_WORKER_PATH = "/cmdeck-push-sw.js";

export const webPushStatus = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:cmdeck:web-push-status",
  tag: CMDECK_WS_METHODS.webPushStatus,
  staleTimeMs: 0,
});

export type WebPushDeviceSupport =
  /** This browser can subscribe to this environment. */
  | "supported"
  /** The desktop app; it has its own notifications. */
  | "desktop"
  /** Another environment than the one serving this page: its worker would be on another origin. */
  | "other-environment"
  /** No service worker or Push API here, such as Safari on iPhone outside a Home Screen app. */
  | "unsupported";

export function webPushDeviceSupport(input: {
  readonly isElectron: boolean;
  readonly servesThisPage: boolean;
  readonly isSecureContext: boolean;
  readonly hasServiceWorker: boolean;
  readonly hasPushManager: boolean;
}): WebPushDeviceSupport {
  if (input.isElectron) return "desktop";
  if (!input.servesThisPage) return "other-environment";
  if (!input.isSecureContext || !input.hasServiceWorker || !input.hasPushManager) {
    return "unsupported";
  }
  return "supported";
}

/** Whether `environmentId` is the primary environment and serves the page from this origin. */
function servesThisPage(environmentId: EnvironmentId): boolean {
  if (appAtomRegistry.get(primaryEnvironmentIdAtom) !== environmentId) return false;
  try {
    return new URL(resolvePrimaryEnvironmentHttpUrl("/")).origin === window.location.origin;
  } catch {
    return false;
  }
}

export function currentDeviceSupport(environmentId: EnvironmentId): WebPushDeviceSupport {
  return webPushDeviceSupport({
    isElectron: window.desktopBridge !== undefined,
    servesThisPage: servesThisPage(environmentId),
    isSecureContext: window.isSecureContext,
    hasServiceWorker: "serviceWorker" in navigator,
    hasPushManager: "PushManager" in window,
  });
}

/** A VAPID public key (base64url, as the server sends it) as the bytes the Push API takes. */
export function applicationServerKey(publicKey: string): Uint8Array<ArrayBuffer> {
  const base64 = publicKey.replaceAll("-", "+").replaceAll("_", "/");
  const binary = atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, "="));
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

/**
 * Our worker's registration, never another worker that happens to cover the scope; with an
 * environment, only the worker registered for it, so another environment's Settings leave it be.
 */
async function ownRegistration(
  environmentId?: EnvironmentId,
): Promise<ServiceWorkerRegistration | null> {
  if (!("serviceWorker" in navigator)) return null;
  const registration = await navigator.serviceWorker.getRegistration("/");
  const worker = registration?.active ?? registration?.waiting ?? registration?.installing;
  if (registration === undefined || worker?.scriptURL.includes(SERVICE_WORKER_PATH) !== true) {
    return null;
  }
  return environmentId === undefined ||
    new URL(worker.scriptURL).searchParams.get("environmentId") === environmentId
    ? registration
    : null;
}

/**
 * Hands the server the subscription this browser still holds before calling it subscribed:
 * Web Push turned off and on from another device makes the server forget every device.
 */
export async function isThisDeviceSubscribed(input: {
  readonly environmentId: EnvironmentId;
  readonly publicKey: string;
}): Promise<boolean> {
  const registration = await ownRegistration(input.environmentId);
  const subscription = await registration?.pushManager.getSubscription();
  if (subscription == null) return false;
  // Made for other server keys, so it cannot get this server's pushes; subscribing replaces it.
  if (!sameKey(subscription.options.applicationServerKey, applicationServerKey(input.publicKey))) {
    return false;
  }
  const response = await sendSubscription("POST", subscription.toJSON()).catch(() => null);
  return response?.ok === true;
}

const sendSubscription = (method: "POST" | "DELETE", body: unknown) =>
  fetch(WEB_PUSH_SUBSCRIPTION_PATH, {
    method,
    credentials: "same-origin",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

export type SubscribeOutcome = "subscribed" | "denied" | "failed";

/** Asks for permission, registers the worker and hands the server this device's subscription. */
export async function subscribeThisDevice(input: {
  readonly environmentId: EnvironmentId;
  readonly publicKey: string;
}): Promise<SubscribeOutcome> {
  if ((await Notification.requestPermission()) !== "granted") return "denied";
  try {
    await navigator.serviceWorker.register(
      `${SERVICE_WORKER_PATH}?environmentId=${encodeURIComponent(input.environmentId)}`,
      { scope: "/" },
    );
    const registration = await navigator.serviceWorker.ready;
    const key = applicationServerKey(input.publicKey);
    const existing = await registration.pushManager.getSubscription();
    // A subscription made for other server keys cannot receive this server's pushes.
    if (existing !== null && !sameKey(existing.options.applicationServerKey, key)) {
      await existing.unsubscribe();
    }
    const subscription = await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: key,
    });
    const response = await sendSubscription("POST", subscription.toJSON());
    if (response.ok) return "subscribed";
    await subscription.unsubscribe();
    return "failed";
  } catch {
    return "failed";
  }
}

function sameKey(current: ArrayBuffer | null, wanted: Uint8Array): boolean {
  if (current === null) return false;
  const bytes = new Uint8Array(current);
  return bytes.length === wanted.length && bytes.every((byte, index) => byte === wanted[index]);
}

/** Drops this device's subscription here and on the server, and removes the worker. */
export async function removeServiceWorker(environmentId: EnvironmentId): Promise<void> {
  const registration = await ownRegistration(environmentId);
  if (registration === null) return;
  const subscription = await registration.pushManager.getSubscription();
  if (subscription !== null) {
    await sendSubscription("DELETE", { endpoint: subscription.endpoint }).catch(() => undefined);
    await subscription.unsubscribe().catch(() => false);
  }
  await registration.unregister();
}

/**
 * Removes the worker once the server says Web Push is off, for a device that subscribed before
 * another device turned it off, and hands a server that forgot it this device's subscription
 * again. Costs nothing on a device that never subscribed.
 */
export function startWebPushCleanup(): void {
  if (window.desktopBridge !== undefined) return;
  void ownRegistration().then((registration) => {
    if (registration === null) return;
    let done = false;
    let stopStatus: (() => void) | undefined;
    let stopPrimary: (() => void) | undefined;
    // Callbacks run during subscribe(), before its stop function exists, so stop afterwards.
    const finish = (
      environmentId: EnvironmentId,
      status: { readonly enabled: boolean; readonly publicKey: string | null },
    ) => {
      done = true;
      queueMicrotask(() => {
        stopStatus?.();
        stopPrimary?.();
      });
      if (!status.enabled) void removeServiceWorker(environmentId);
      else if (status.publicKey !== null) {
        void isThisDeviceSubscribed({ environmentId, publicKey: status.publicKey });
      }
    };
    stopPrimary = appAtomRegistry.subscribe(
      primaryEnvironmentIdAtom,
      (environmentId) => {
        stopStatus?.();
        stopStatus = undefined;
        if (done || environmentId === null) return;
        stopStatus = appAtomRegistry.subscribe(
          webPushStatus({ environmentId, input: {} }),
          (result) => {
            if (!done && AsyncResult.isSuccess(result)) {
              finish(environmentId, result.value);
            }
          },
          { immediate: true },
        );
      },
      { immediate: true },
    );
  });
}
