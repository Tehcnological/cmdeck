import {
  type ConnectionCatalogEntry,
  connectionRoutes,
  routeHttpBaseUrl,
  type SupervisorConnectionState,
} from "@t3tools/client-runtime/connection";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { getMessages, msg } from "gt-react";

import { toastManager } from "../components/ui/toast";
import { environmentCatalog } from "../connection/catalog";
import { appAtomRegistry } from "../rpc/atomRegistry";

export function isAccessLoginBlocked(state: SupervisorConnectionState): boolean {
  return state.phase === "blocked" && state.lastFailure?.failureCause === "access_login";
}

/**
 * Where signing in again goes. Reloading this page is a top-level navigation Access intercepts and
 * returns from, and the reloaded app reconnects; another origin opens in its own tab instead.
 */
export function accessSignInTarget(
  entry: ConnectionCatalogEntry,
  pageOrigin: string,
): { readonly kind: "reload" } | { readonly kind: "open"; readonly url: string } | null {
  for (const route of connectionRoutes(entry)) {
    const base = routeHttpBaseUrl(route);
    if (base === null) continue;
    const origin = new URL(base).origin;
    return origin === pageOrigin ? { kind: "reload" } : { kind: "open", url: `${origin}/` };
  }
  return null;
}

/**
 * Fork-only (WI-3.09): while an environment is blocked on an expired Cloudflare Access sign-in, a
 * toast that stays until it recovers offers to sign in again.
 */
export function startAccessGatePrompt(): () => void {
  const toasts = new Map<EnvironmentId, ReturnType<typeof toastManager.add>>();
  const watched = new Map<EnvironmentId, () => void>();
  const pending = new Set<EnvironmentId>();
  const close = (environmentId: EnvironmentId) => {
    pending.delete(environmentId);
    const id = toasts.get(environmentId);
    if (id === undefined) return;
    toasts.delete(environmentId);
    toastManager.close(id);
  };
  const show = async (entry: ConnectionCatalogEntry) => {
    const environmentId = entry.target.environmentId;
    const target = accessSignInTarget(entry, window.location.origin);
    if (toasts.has(environmentId) || pending.has(environmentId) || target === null) return;
    pending.add(environmentId);
    const m = await getMessages();
    // Closed while the catalog loaded.
    if (!pending.delete(environmentId)) return;
    toasts.set(
      environmentId,
      toastManager.add({
        type: "warning",
        timeout: 0,
        title: m(msg("Sign in to Cloudflare Access again")),
        description: m(
          msg`Your sign-in for ${{ host: entry.target.label }} expired, so CMDeck stopped reconnecting.`,
        ),
        actionProps: {
          children: m(msg("Sign in")),
          onClick: () => {
            if (target.kind === "reload") window.location.reload();
            else window.open(target.url, "_blank", "noopener");
          },
        },
        data: { hideCopyButton: true },
      }),
    );
  };
  const follow = (entries: ReadonlyMap<EnvironmentId, ConnectionCatalogEntry>) => {
    for (const [environmentId, unsubscribe] of watched) {
      if (entries.has(environmentId)) continue;
      unsubscribe();
      watched.delete(environmentId);
      close(environmentId);
    }
    for (const [environmentId, entry] of entries) {
      if (watched.has(environmentId)) continue;
      watched.set(
        environmentId,
        appAtomRegistry.subscribe(
          environmentCatalog.stateAtom(environmentId),
          (result) => {
            const state = AsyncResult.getOrElse(result, () => null);
            if (state !== null && isAccessLoginBlocked(state)) void show(entry);
            else close(environmentId);
          },
          { immediate: true },
        ),
      );
    }
  };
  const unsubscribeCatalog = appAtomRegistry.subscribe(
    environmentCatalog.catalogValueAtom,
    (catalog) => follow(catalog.entries),
    { immediate: true },
  );
  return () => {
    unsubscribeCatalog();
    follow(new Map());
  };
}
