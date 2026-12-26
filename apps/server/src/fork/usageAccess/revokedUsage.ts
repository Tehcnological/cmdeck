import {
  ProviderInstanceId,
  type ProviderDriverKind,
  type ProviderInstanceConfigMap,
} from "@t3tools/contracts/providerInstance";
import type { AnyProviderDriver } from "@t3tools/provider-core/server/driver";
import * as ProviderHost from "@t3tools/provider-core/server/ProviderHost";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { resolveAntigravityInstanceDirectories } from "../../provider/antigravityAuthSupport.ts";

/**
 * Clears usage copies of every instance whose usage access was taken back (or that was removed),
 * through its driver, so a parked, unavailable or rebuilt instance is cleared too.
 */
export const clearRevokedUsage = <R>(
  driversById: ReadonlyMap<ProviderDriverKind, AnyProviderDriver<R>>,
  previous: ProviderInstanceConfigMap,
  next: ProviderInstanceConfigMap,
) =>
  Effect.forEach(
    Object.entries(previous),
    ([rawInstanceId, entry]) => {
      const instanceId = ProviderInstanceId.make(rawInstanceId);
      const clear = driversById.get(entry.driver)?.clearUsage;
      return clear && entry.usageAccess === "allowed" && next[instanceId]?.usageAccess !== "allowed"
        ? clear(instanceId)
        : Effect.void;
    },
    { discard: true },
  );

/** Removes the usage home `makeAntigravityUsageProbe` copies the instance's sign-in into. */
export const clearAntigravityUsageHome = Effect.fn("clearAntigravityUsageHome")(
  function* (instanceId: ProviderInstanceId) {
    const host = yield* ProviderHost.ProviderHost;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const { profile } = yield* resolveAntigravityInstanceDirectories(
      host.paths.stateDir,
      instanceId,
    );
    yield* fs.remove(path.join(profile, "usage-home"), { recursive: true, force: true });
  },
  (effect) => Effect.ignore(effect),
);
