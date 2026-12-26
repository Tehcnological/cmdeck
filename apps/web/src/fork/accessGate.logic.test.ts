import {
  AVAILABLE_CONNECTION_STATE,
  ConnectionBlockedError,
  ConnectionTransientError,
  PrimaryConnectionTarget,
  RelayConnectionTarget,
} from "@t3tools/client-runtime/connection";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Option from "effect/Option";
import { describe, expect, it } from "vite-plus/test";

import { accessSignInTarget, isAccessLoginBlocked } from "./accessGate";

const environmentId = EnvironmentId.make("env-1");
const primary = (httpBaseUrl: string) => ({
  target: new PrimaryConnectionTarget({
    environmentId,
    label: "Host",
    httpBaseUrl,
    wsBaseUrl: httpBaseUrl.replace(/^http/, "ws"),
  }),
  profile: Option.none(),
  enabled: true,
});

describe("accessSignInTarget", () => {
  it("reloads the page when the environment is this page's own origin", () => {
    expect(
      accessSignInTarget(primary("https://t3.example.com/"), "https://t3.example.com"),
    ).toEqual({ kind: "reload" });
  });

  it("opens another origin in its own tab, so this app keeps running", () => {
    expect(accessSignInTarget(primary("https://t3.example.com/"), "https://other.example")).toEqual(
      { kind: "open", url: "https://t3.example.com/" },
    );
  });

  it("has nowhere to go for a route without an address", () => {
    expect(
      accessSignInTarget(
        {
          target: new RelayConnectionTarget({ environmentId, label: "Host" }),
          profile: Option.none(),
          enabled: true,
        },
        "https://t3.example.com",
      ),
    ).toBeNull();
  });
});

describe("isAccessLoginBlocked", () => {
  const blocked = (lastFailure: ConnectionBlockedError | ConnectionTransientError) => ({
    ...AVAILABLE_CONNECTION_STATE,
    phase:
      lastFailure._tag === "ConnectionBlockedError" ? ("blocked" as const) : ("backoff" as const),
    lastFailure,
  });

  it("is true only for a connection blocked on an Access sign-in", () => {
    expect(
      isAccessLoginBlocked(
        blocked(
          new ConnectionBlockedError({
            reason: "authentication",
            detail: "x",
            failureCause: "access_login",
          }),
        ),
      ),
    ).toBe(true);
    expect(
      isAccessLoginBlocked(
        blocked(new ConnectionBlockedError({ reason: "authentication", detail: "x" })),
      ),
    ).toBe(false);
    expect(
      isAccessLoginBlocked(
        blocked(new ConnectionTransientError({ reason: "network", detail: "x" })),
      ),
    ).toBe(false);
    expect(isAccessLoginBlocked(AVAILABLE_CONNECTION_STATE)).toBe(false);
  });
});
