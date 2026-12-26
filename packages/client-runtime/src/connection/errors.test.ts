import { EnvironmentAuthInvalidError } from "@t3tools/contracts/environmentHttp";
import { RelayEnvironmentConnectNotAuthorizedError } from "@t3tools/contracts/relay";
import {
  EnvironmentRemoteTransportNotAllowedError,
  REMOTE_TRANSPORT_NOT_ALLOWED_CODE,
  REMOTE_TRANSPORT_NOT_ALLOWED_MESSAGE,
} from "@t3tools/contracts/fork";
import * as Effect from "effect/Effect";
import { describe, expect, it } from "@effect/vitest";

import {
  isHostCredentialRefusal,
  mapManagedRelayError,
  mapRemoteDpopEnvironmentError,
  mapRemoteEnvironmentError,
} from "./errors.ts";
import { ManagedRelayRequestFailedError } from "../relay/managedRelay.ts";
import { executeEnvironmentHttpRequest } from "../rpc/http.ts";

describe("mapManagedRelayError", () => {
  it("retries a tunnel that is still being set up, and blocks other refusals", () => {
    const mapConnectRefusal = (reason: RelayEnvironmentConnectNotAuthorizedError["reason"]) => {
      const relayError = new RelayEnvironmentConnectNotAuthorizedError({
        code: "environment_connect_not_authorized",
        reason,
        traceId: "trace-connect-refused",
      });
      return mapManagedRelayError(
        new ManagedRelayRequestFailedError({
          action: "connect relay environment",
          cause: relayError,
          relayError,
        }),
      );
    };

    expect(mapConnectRefusal("managed_endpoint_allocation_not_ready")).toMatchObject({
      _tag: "ConnectionTransientError",
      reason: "endpoint-unavailable",
      detail: "The environment's T3 Connect tunnel is still being set up.",
      traceId: "trace-connect-refused",
    });
    expect(mapConnectRefusal("endpoint_provider_not_managed")).toMatchObject({
      _tag: "ConnectionBlockedError",
      reason: "permission",
      detail: expect.stringContaining("turn T3 Connect on"),
    });
    expect(mapConnectRefusal(undefined)).toMatchObject({
      _tag: "ConnectionBlockedError",
      reason: "permission",
    });
  });
});

describe("remote transport policy refusal", () => {
  it.effect("names the host's transport policy instead of a generic failure", () =>
    Effect.gen(function* () {
      const refusal = new EnvironmentRemoteTransportNotAllowedError({
        code: REMOTE_TRANSPORT_NOT_ALLOWED_CODE,
        message: REMOTE_TRANSPORT_NOT_ALLOWED_MESSAGE,
      });
      const failure = yield* Effect.flip(
        executeEnvironmentHttpRequest(
          "http://192.168.6.3:3783/oauth/token",
          1_000,
          Effect.fail(refusal),
        ),
      );
      expect(failure).toBe(refusal);
      const mapped = mapRemoteEnvironmentError(failure);
      // Pairing again cannot fix a refused route, and the host's other routes still get tried.
      expect(isHostCredentialRefusal(mapped)).toBe(false);
      expect(mapped).toMatchObject({
        _tag: "ConnectionBlockedError",
        reason: "configuration",
        hop: "server",
        detail:
          "This host only accepts connections over Tailscale, SSH, or from the host itself. Connect over one of those, or turn off Private transports only in Settings → Sharing & access on the host.",
      });
    }),
  );
});

describe("mapRemoteEnvironmentError / mapRemoteDpopEnvironmentError", () => {
  it("maps expired and revoked sessions without adding a clock-skew hint", () => {
    const expired = new EnvironmentAuthInvalidError({
      code: "auth_invalid",
      reason: "invalid_credential",
      credentialFailureReason: "session_expired",
      traceId: "trace-expired",
    });
    const mappedDirect = mapRemoteEnvironmentError(expired, "direct");
    expect(mappedDirect).toMatchObject({
      _tag: "ConnectionBlockedError",
      reason: "authentication",
      failureCause: "session_expired",
      detail: "The environment session has expired.",
      hop: "server",
      via: "direct",
    });
    expect(isHostCredentialRefusal(mappedDirect)).toBe(true);

    const mappedDpop = mapRemoteDpopEnvironmentError(expired, "direct");
    expect(mappedDpop).toMatchObject({
      _tag: "ConnectionBlockedError",
      reason: "authentication",
      failureCause: "session_expired",
      detail: "The environment session has expired.",
    });
    expect(mappedDpop.detail).not.toContain("clock skew");

    const revoked = mapRemoteDpopEnvironmentError(
      new EnvironmentAuthInvalidError({
        code: "auth_invalid",
        reason: "invalid_credential",
        credentialFailureReason: "session_revoked",
        traceId: "trace-revoked",
      }),
      "direct",
    );
    expect(revoked).toMatchObject({
      _tag: "ConnectionBlockedError",
      reason: "authentication",
      failureCause: "session_revoked",
      detail: "The environment session was revoked.",
    });
    expect(isHostCredentialRefusal(revoked)).toBe(true);
  });

  it("maps missing credentials and non-clock DPoP proof failures to distinct causes", () => {
    expect(
      mapRemoteEnvironmentError(
        new EnvironmentAuthInvalidError({
          code: "auth_invalid",
          reason: "missing_credential",
          traceId: "trace-missing",
        }),
        "direct",
      ),
    ).toMatchObject({
      _tag: "ConnectionBlockedError",
      reason: "authentication",
      failureCause: "missing_credential",
      detail: "The environment did not receive credentials for this request.",
    });

    expect(
      mapRemoteDpopEnvironmentError(
        new EnvironmentAuthInvalidError({
          code: "auth_invalid",
          reason: "invalid_credential",
          dpopFailureReason: "request_mismatch",
          traceId: "trace-dpop",
        }),
        "direct",
      ),
    ).toMatchObject({
      _tag: "ConnectionBlockedError",
      reason: "authentication",
      failureCause: "dpop_proof_rejected",
    });
  });
});
