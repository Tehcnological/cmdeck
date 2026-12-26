import type { AdvertisedEndpoint } from "@t3tools/contracts/remoteAccess";
import { describe, expect, it } from "vite-plus/test";

import {
  endpointDefaultPreferenceKey,
  resolveAdvertisedEndpointPairingUrl,
  selectPairingEndpoint,
} from "../components/settings/ConnectionsSettings.logic";
import { tunnelPairingEndpoint } from "../components/settings/RemoteAccessSettings.logic";
import {
  pairingEndpointsAllowedByTransportPolicy,
  urlAllowedByTransportPolicy,
} from "./transportPolicy.logic";

const endpoint = (
  input: Pick<AdvertisedEndpoint, "id" | "label" | "httpBaseUrl" | "reachability"> & {
    readonly isDefault?: boolean;
  },
): AdvertisedEndpoint => ({
  ...input,
  provider: { id: "desktop-core", label: "Desktop", kind: "core", isAddon: false },
  wsBaseUrl: input.httpBaseUrl.replace(/^http/u, "ws"),
  compatibility: { hostedHttpsApp: "unknown", desktopApp: "compatible" },
  source: "desktop-core",
  status: "available",
});

const loopback = endpoint({
  id: "desktop-loopback:3783",
  label: "This machine",
  httpBaseUrl: "http://127.0.0.1:3783",
  reachability: "loopback",
});
const lan = endpoint({
  id: "desktop-lan:http://192.168.6.3:3783",
  label: "Local network",
  httpBaseUrl: "http://192.168.6.3:3783",
  reachability: "lan",
  isDefault: true,
});
const mesh = endpoint({
  id: "desktop-mesh:wg0:http://10.8.0.2:3783",
  label: "Direct mesh (wg0)",
  httpBaseUrl: "http://10.8.0.2:3783",
  reachability: "lan",
});
const tailscaleIp = endpoint({
  id: "tailscale-ip:http://100.72.10.4:3783",
  label: "Tailscale IP",
  httpBaseUrl: "http://100.72.10.4:3783",
  reachability: "private-network",
});
const tailscaleHttps = endpoint({
  id: "tailscale-magicdns:https://cmd2.tail1234.ts.net",
  label: "Tailscale HTTPS",
  httpBaseUrl: "https://cmd2.tail1234.ts.net",
  reachability: "private-network",
});
const tunnel = tunnelPairingEndpoint("https://cmdeck.example.com")!;

describe("pairing links under the private transport policy", () => {
  it("offers the Tailscale address instead of the LAN default", () => {
    const allowed = pairingEndpointsAllowedByTransportPolicy(
      [loopback, lan, mesh, tailscaleIp, tunnel],
      "private-e2ee-only",
    );
    expect(allowed.map((entry) => entry.id)).toEqual([loopback.id, tailscaleIp.id]);
    // The LAN endpoint stays the saved default; the link must still skip it.
    const selected = selectPairingEndpoint(allowed, endpointDefaultPreferenceKey(lan));
    expect(selected && resolveAdvertisedEndpointPairingUrl(selected, "token")).toBe(
      "http://100.72.10.4:3783/pair#token=token",
    );
  });

  it("keeps Tailscale HTTPS and offers no link when only this machine is allowed", () => {
    expect(
      pairingEndpointsAllowedByTransportPolicy([lan, tailscaleHttps], "private-e2ee-only"),
    ).toEqual([tailscaleHttps]);
    const allowed = pairingEndpointsAllowedByTransportPolicy([loopback, lan], "private-e2ee-only");
    expect(selectPairingEndpoint(allowed, endpointDefaultPreferenceKey(lan))).toBeNull();
  });

  it("leaves every endpoint when the host accepts any transport", () => {
    const endpoints = [loopback, lan, mesh, tailscaleIp, tunnel];
    expect(pairingEndpointsAllowedByTransportPolicy(endpoints, "any")).toEqual(endpoints);
    expect(pairingEndpointsAllowedByTransportPolicy(endpoints, null)).toEqual(endpoints);
    expect(urlAllowedByTransportPolicy("http://192.168.6.3:3783", "any")).toBe(true);
    expect(urlAllowedByTransportPolicy("http://192.168.6.3:3783", "private-e2ee-only")).toBe(false);
    expect(urlAllowedByTransportPolicy("http://[::1]:3783", "private-e2ee-only")).toBe(true);
  });
});
