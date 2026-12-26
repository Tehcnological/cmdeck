import type { AdvertisedEndpoint } from "@t3tools/contracts/remoteAccess";
import type { RemoteTransportPolicy } from "@t3tools/contracts/settings";
import {
  isLocalLoopbackHost,
  isSharedAddressSpaceHost,
  isTailnetHost,
} from "@t3tools/shared/hostClassification";

/**
 * Whether a device dialing `url` directly passes the host's transport policy. Mirrors the
 * server's `classifyRequestTransport`: only loopback and Tailscale addresses pass
 * `private-e2ee-only`, so a LAN, mesh or tunnel link would burn a pairing token for nothing.
 */
export function urlAllowedByTransportPolicy(
  url: string,
  policy: RemoteTransportPolicy | null,
): boolean {
  if (policy !== "private-e2ee-only") return true;
  let hostname: string;
  try {
    hostname = new URL(url).hostname;
  } catch {
    return false;
  }
  return (
    isLocalLoopbackHost(hostname) || isSharedAddressSpaceHost(hostname) || isTailnetHost(hostname)
  );
}

export function pairingEndpointsAllowedByTransportPolicy(
  endpoints: ReadonlyArray<AdvertisedEndpoint>,
  policy: RemoteTransportPolicy | null,
): ReadonlyArray<AdvertisedEndpoint> {
  return policy === "private-e2ee-only"
    ? endpoints.filter((endpoint) => urlAllowedByTransportPolicy(endpoint.httpBaseUrl, policy))
    : endpoints;
}
