import { createEnvironmentRpcQueryAtomFamily } from "@t3tools/client-runtime/state/runtime";
import {
  CMDECK_WS_METHODS,
  type EnvironmentId,
  WEB_PUSH_SUBSCRIPTION_PATH,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";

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

/** Our worker's registration, never another worker that happens to cover the scope. */
async function ownRegistration(): Promise<ServiceWorkerRegistration | null> {
  if (!("serviceWorker" in navigator)) return null;
  const registration = await navigator.serviceWorker.getRegistration("/");
  const worker = registration?.active ?? registration?.waiting ?? registration?.installing;
  return registration !== undefined && worker?.scriptURL.includes(SERVICE_WORKER_PATH) === true
    ? registration
    : null;
}

export async function isThisDeviceSubscribed(): Promise<boolean> {
  const registration = await ownRegistration();
  return (await registration?.pushManager.getSubscription()) != null;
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
export async function removeServiceWorker(): Promise<void> {
  const registration = await ownRegistration();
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
 * another device turned it off. Costs nothing on a device that never subscribed.
 */
export function startWebPushCleanup(): void {
  if (window.desktopBridge !== undefined) return;
  void ownRegistration().then((registration) => {
    if (registration === null) return;
    let done = false;
    let stopStatus: (() => void) | undefined;
    let stopPrimary: (() => void) | undefined;
    // Callbacks run during subscribe(), before its stop function exists, so stop afterwards.
    const finish = (enabled: boolean) => {
      done = true;
      queueMicrotask(() => {
        stopStatus?.();
        stopPrimary?.();
      });
      if (!enabled) void removeServiceWorker();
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
            if (!done && AsyncResult.isSuccess(result)) finish(result.value.enabled);
          },
          { immediate: true },
        );
      },
      { immediate: true },
    );
  });
}
