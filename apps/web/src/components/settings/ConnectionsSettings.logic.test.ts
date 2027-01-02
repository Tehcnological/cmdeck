import {
  pairingShareOptions,
  togglePairingScopeSelection,
} from "@t3tools/client-runtime/environment-access";
import type { DesktopUpdateState } from "@t3tools/contracts/ipc";
import type { AdvertisedEndpoint } from "@t3tools/contracts/remoteAccess";
import { describe, expect, it } from "vite-plus/test";
import {
  isServerNetworkAccessible,
  parseManualDesktopSshTarget,
  resolveAdvertisedEndpointPairingUrl,
  resolveCurrentOriginPairingUrl,
  resolveLocalVersionStatusLabel,
  resolveTailscaleHttpsRow,
  selectQrEndpointOption,
} from "./ConnectionsSettings.logic";

describe("togglePairingScopeSelection", () => {
  it.each([
    {
      label: "adds terminal:read when terminal:operate is selected",
      current: ["orchestration:read"],
      scope: "terminal:operate",
      checked: true,
      expected: ["orchestration:read", "terminal:operate", "terminal:read"],
    },
    {
      label: "drops terminal:operate when terminal:read is cleared",
      current: ["terminal:read", "terminal:operate", "relay:read"],
      scope: "terminal:read",
      checked: false,
      expected: ["relay:read"],
    },
    {
      label: "toggles unrelated scopes on their own",
      current: ["terminal:read"],
      scope: "filesystem:read",
      checked: true,
      expected: ["terminal:read", "filesystem:read"],
    },
  ] as const)("$label", ({ current, scope, checked, expected }) => {
    expect(togglePairingScopeSelection(current, scope, checked)).toEqual(expected);
  });
});

describe("resolveCurrentOriginPairingUrl", () => {
  it.each([
    ["t3code://app/settings/connections", null],
    ["http://127.0.0.1:3774/settings", null],
    ["http://t3.localhost:3773/settings/connections", null],
    ["http://t3.localhost.:3773/settings", null],
    ["https://host.example.ts.net/settings", "https://host.example.ts.net/pair#token=abc"],
  ])("from %s", (href, expected) => {
    expect(resolveCurrentOriginPairingUrl("abc", href)).toBe(expected);
  });
});

describe("resolveAdvertisedEndpointPairingUrl", () => {
  const endpoint = (
    id: string,
    httpBaseUrl: string,
    hostedHttpsApp: AdvertisedEndpoint["compatibility"]["hostedHttpsApp"],
  ): AdvertisedEndpoint => ({
    id,
    label: id,
    provider: { id: "tailscale", label: "Tailscale", kind: "private-network", isAddon: true },
    httpBaseUrl,
    wsBaseUrl: httpBaseUrl.replace(/^http/u, "ws"),
    reachability: "private-network",
    compatibility: { hostedHttpsApp, desktopApp: "compatible" },
    source: "desktop-addon",
    status: "available",
    isDefault: false,
  });

  it("pairs Tailscale HTTPS on this machine's own /pair route, never a hosted app", () => {
    const https = endpoint("tailscale-magicdns:box", "https://box.tail1234.ts.net/", "compatible");
    expect(resolveAdvertisedEndpointPairingUrl(https, "PAIRCODE", "KEY")).toBe(
      "https://box.tail1234.ts.net/pair#token=PAIRCODE&pk=KEY",
    );
    expect(
      pairingShareOptions({
        endpoints: [https],
        credential: "PAIRCODE",
        serverIdentityKey: "KEY",
      })[0]?.detail,
    ).toBe("Opens this machine's web app in a browser");
  });

  it("keeps the Tailscale IP route on its own address", () => {
    const ip = endpoint("tailscale-ip:box", "http://100.64.1.2:3773/", "mixed-content-blocked");
    expect(resolveAdvertisedEndpointPairingUrl(ip, "PAIRCODE")).toBe(
      "http://100.64.1.2:3773/pair#token=PAIRCODE",
    );
    expect(pairingShareOptions({ endpoints: [ip], credential: "PAIRCODE" })[0]?.detail).toBe(
      "Devices on your private network",
    );
  });
});

describe("selectQrEndpointOption", () => {
  const options = [
    {
      id: "desktop-loopback:4780",
      preferenceKey: "desktop-core:loopback:http",
      qrShareable: false,
    },
    {
      id: "tailscale-ip:http://100.84.12.7:4780",
      preferenceKey: "tailscale:ip:http",
      qrShareable: true,
    },
    {
      id: "tailscale-ip:http://100.84.12.8:4780",
      preferenceKey: "tailscale:ip:http",
      qrShareable: true,
    },
    {
      id: "desktop-lan:http://192.168.1.42:4780",
      preferenceKey: "desktop-core:lan:http",
      qrShareable: true,
    },
  ];

  it("skips non-QR-shareable options in the fallback so the panel never opens on loopback", () => {
    expect(selectQrEndpointOption(options, "tailscale-ip:gone", "nope")?.id).toBe(
      "tailscale-ip:http://100.84.12.7:4780",
    );
  });
});
describe("isServerNetworkAccessible", () => {
  const served = [{ kind: "tailnet", httpBaseUrl: "https://host.example.ts.net:8443/" }] as const;
  it.each([
    { authPolicy: "remote-reachable", directEndpoints: undefined, expected: true },
    { authPolicy: "loopback-browser", directEndpoints: undefined, expected: false },
    { authPolicy: "loopback-browser", directEndpoints: served, expected: true },
  ] as const)("$authPolicy with $directEndpoints.length endpoints", (row) => {
    expect(isServerNetworkAccessible(row)).toBe(row.expected);
  });
});

describe("resolveTailscaleHttpsRow", () => {
  const serveOn = { tailscaleServeEnabled: true, tailscaleServePort: 443 };

  it("stays on and says why when Serve was turned on but does not answer", () => {
    const row = resolveTailscaleHttpsRow(
      { status: "unavailable", issue: "tailscale-https-disabled" },
      serveOn,
    );
    expect(row.checked).toBe(true);
    expect(row.issue).toContain("Turn on HTTPS Certificates");
    expect(row.adminConsoleUrl).toBe("https://login.tailscale.com/admin/dns");
  });

  it("names the held port", () => {
    expect(
      resolveTailscaleHttpsRow(
        { status: "unavailable", issue: "tailscale-serve-port-in-use" },
        { tailscaleServeEnabled: true, tailscaleServePort: 8443 },
      ).issue,
    ).toContain("port 8443");
  });

  it("stays on so it can be turned off when Tailscale reports no MagicDNS name", () => {
    expect(resolveTailscaleHttpsRow(null, serveOn)).toEqual({
      checked: true,
      issue: null,
      adminConsoleUrl: null,
    });
  });

  it("shows no issue while serving or while off", () => {
    expect(resolveTailscaleHttpsRow({ status: "available" }, serveOn).issue).toBeNull();
    expect(
      resolveTailscaleHttpsRow(
        { status: "unavailable" },
        { tailscaleServeEnabled: false, tailscaleServePort: 443 },
      ),
    ).toEqual({ checked: false, issue: null, adminConsoleUrl: null });
  });
});

describe("parseManualDesktopSshTarget", () => {
  it.each(["22", "۲۲", "٢٢"])("reads port %s as 22", (port) => {
    expect(parseManualDesktopSshTarget({ host: "example.com", username: "", port }).port).toBe(22);
  });
});

describe("resolveLocalVersionStatusLabel", () => {
  const baseState: DesktopUpdateState = {
    enabled: true,
    channel: "latest",
    status: "up-to-date",
    currentVersion: "0.1.16",
    hostArch: "arm64",
    appArch: "arm64",
    runningUnderArm64Translation: false,
    availableVersion: null,
    downloadedVersion: null,
    downloadPercent: null,
    checkedAt: "2026-12-17T00:00:00.000Z",
    message: null,
    errorContext: null,
    canRetry: false,
    releaseNotes: [],
    omittedReleaseCount: 0,
  };

  it.each([
    { errorContext: "check", availableVersion: null, expected: "Could not check for updates" },
    { errorContext: "download", availableVersion: null, expected: "Update failed" },
    { errorContext: "download", availableVersion: "0.1.17", expected: "Update 0.1.17 available" },
  ] as const)("labels a failed $errorContext with $availableVersion", (row) => {
    expect(
      resolveLocalVersionStatusLabel({
        ...baseState,
        status: "error",
        errorContext: row.errorContext,
        availableVersion: row.availableVersion,
        canRetry: row.availableVersion !== null,
      }),
    ).toBe(row.expected);
  });
});
