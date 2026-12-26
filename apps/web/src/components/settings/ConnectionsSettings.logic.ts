import {
  endpointDefaultPreferenceKey,
  resolveAdvertisedEndpointPairingUrl,
  resolveCurrentOriginPairingUrl,
  resolveDirectPairingUrl,
  selectPairingEndpoint as selectBasePairingEndpoint,
} from "@t3tools/client-runtime/environment-access";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import type { TimestampFormat } from "@t3tools/contracts/settings";
import { mSource, msg } from "gt-react";

import { getPairingTokenFromUrl } from "@t3tools/shared/remote";
import { readHostedPairingRequest } from "../../hostedPairing";
import type { MessageResolver } from "../../i18n/messages";
import { isPickOnlyEndpointId } from "./RemoteAccessSettings.logic";
import { formatDateTimeTimestamp } from "../../timestampFormat";
import type { AuthClientMetadata, ServerAuthPolicy } from "@t3tools/contracts/auth";
import type {
  DesktopBridge,
  DesktopServerExposureState,
  DesktopSshEnvironmentTarget,
  DesktopUpdateState,
  DesktopWslState,
} from "@t3tools/contracts/ipc";
import type { AdvertisedEndpoint } from "@t3tools/contracts/remoteAccess";
import type { ServerDirectEndpoint } from "@t3tools/contracts/server";
import {
  getDesktopUpdateDownloadedVersion,
  resolveDesktopUpdateButtonAction,
} from "../desktopUpdate.logic";

type WslEnableBridge = Pick<DesktopBridge, "setWslBackendEnabled" | "setWslDistro" | "setWslOnly">;

/** Desktop skips Tailscale probing until network/Serve is enabled to avoid macOS prompts; a missing
 * endpoint then means unchecked, not unavailable. */
export function isTailscaleDetectionSkipped(
  state: Pick<DesktopServerExposureState, "mode" | "tailscaleServeEnabled"> | null,
): boolean {
  return state !== null && state.mode !== "network-accessible" && !state.tailscaleServeEnabled;
}

const TAILSCALE_HTTPS_ADMIN_URL = "https://login.tailscale.com/admin/dns";

/**
 * The switch follows the saved Serve setting, not the probe: a Serve that never answered must still
 * show as on, say why, and be possible to turn off. `issue` is null while it serves or is off.
 */
export function resolveTailscaleHttpsRow(
  endpoint: Pick<AdvertisedEndpoint, "status" | "issue"> | null,
  state: Pick<DesktopServerExposureState, "tailscaleServeEnabled" | "tailscaleServePort"> | null,
  resolve: MessageResolver = mSource,
): {
  readonly checked: boolean;
  readonly issue: string | null;
  readonly adminConsoleUrl: string | null;
} {
  const checked = state?.tailscaleServeEnabled === true;
  if (!checked || endpoint === null || endpoint.status === "available") {
    return { checked, issue: null, adminConsoleUrl: null };
  }
  switch (endpoint.issue) {
    case "tailscale-https-disabled":
      return {
        checked,
        issue: resolve(
          msg(
            "Tailscale HTTPS certificates are off for this tailnet. Turn on HTTPS Certificates on the DNS page of the Tailscale admin console. CMDeck retries on its own.",
          ),
        ),
        adminConsoleUrl: TAILSCALE_HTTPS_ADMIN_URL,
      };
    case "tailscale-serve-port-in-use":
      return {
        checked,
        issue: resolve(
          msg`Another app already serves Tailscale HTTPS port ${{ port: String(state?.tailscaleServePort ?? 443) }} on this machine. Turn this off and pick another port, or remove that app's route (see ${{ command: "tailscale serve status" }}).`,
        ),
        adminConsoleUrl: null,
      };
    default:
      return {
        checked,
        issue: resolve(
          msg`Tailscale Serve is on but not answering yet. The first HTTPS certificate can take a minute. If this stays, run ${{ command: "tailscale serve status" }} on this machine.`,
        ),
        adminConsoleUrl: null,
      };
  }
}

export function resolveTailscaleServeBaseUrl(
  endpoint: Pick<AdvertisedEndpoint, "httpBaseUrl"> | null,
  port: number,
  isPortValid: boolean,
): string | null {
  if (!endpoint) return null;
  if (!isPortValid) return endpoint.httpBaseUrl;
  try {
    const url = new URL(endpoint.httpBaseUrl);
    url.port = String(port);
    return url.toString().replace(/\/$/u, "");
  } catch {
    return endpoint.httpBaseUrl;
  }
}

export function isWslSettingsRowVisible(input: {
  readonly state: DesktopWslState | null;
  readonly error: string | null;
}): boolean {
  const { state, error } = input;
  return state ? state.available || state.enabled || state.wslOnly : error !== null;
}

/**
 * Once client/server versions match, this passive Version label follows the sidebar update action,
 * including retryable failures. Rechecks retain downloaded-update labels; `state` is null outside desktop.
 */
export function resolveLocalVersionStatusLabel(
  state: DesktopUpdateState | null,
  resolve: MessageResolver = mSource,
): string {
  if (!state) return resolve(msg("Up to date"));
  if (state.status === "downloading") {
    return state.availableVersion
      ? resolve(msg`Downloading update ${{ version: state.availableVersion }}`)
      : resolve(msg("Downloading update"));
  }
  const action = resolveDesktopUpdateButtonAction(state);
  if (
    action === "install" ||
    state.status === "downloaded" ||
    (state.status === "checking" && state.downloadedVersion !== null)
  ) {
    const version = getDesktopUpdateDownloadedVersion(state);
    return version
      ? resolve(msg`Update ${{ version }} downloaded`)
      : resolve(msg("Update downloaded"));
  }
  if (action === "download" || state.status === "manual") {
    return state.availableVersion
      ? resolve(msg`Update ${{ version: state.availableVersion }} available`)
      : resolve(msg("Update available"));
  }
  if (state.status === "error") {
    return state.errorContext === "check"
      ? resolve(msg("Could not check for updates"))
      : resolve(msg("Update failed"));
  }
  return resolve(msg("Up to date"));
}

export {
  endpointDefaultPreferenceKey,
  resolveAdvertisedEndpointPairingUrl,
  resolveCurrentOriginPairingUrl,
  resolveDirectPairingUrl,
};

export type QrEndpointOption = {
  readonly id: string;
  /** Unique for VPN addresses, shared by type otherwise; used only to match the saved default. */
  readonly preferenceKey: string;
  readonly qrShareable: boolean;
};

export function selectPairingEndpoint(
  endpoints: ReadonlyArray<AdvertisedEndpoint>,
  defaultEndpointKey?: string | null,
): AdvertisedEndpoint | null {
  const availableEndpoints = endpoints.filter((endpoint) => endpoint.status !== "unavailable");
  if (defaultEndpointKey) {
    const selectedEndpoint = availableEndpoints.find(
      (endpoint) => endpointDefaultPreferenceKey(endpoint) === defaultEndpointKey,
    );
    if (selectedEndpoint) {
      return selectedEndpoint;
    }
  }
  return selectBasePairingEndpoint(
    availableEndpoints.filter((endpoint) => !isPickOnlyEndpointId(endpoint.id)),
    null,
  );
}

export function selectQrEndpointOption<T extends QrEndpointOption>(
  options: ReadonlyArray<T>,
  selectedId: string | null,
  defaultPreferenceKey: string | null,
): T | null {
  const automaticOptions = options.filter((option) => !isPickOnlyEndpointId(option.id));
  return (
    (selectedId !== null ? options.find((option) => option.id === selectedId) : undefined) ??
    (defaultPreferenceKey !== null
      ? options.find((option) => option.preferenceKey === defaultPreferenceKey)
      : undefined) ??
    automaticOptions.find((option) => option.qrShareable) ??
    automaticOptions[0] ??
    null
  );
}
export async function applyWslEnableSelection(input: {
  readonly bridge: WslEnableBridge;
  readonly mode: "both" | "wsl-only";
  readonly nextDistro: string | null;
  readonly persistedDistro: string | null;
}): Promise<DesktopWslState> {
  const { bridge, mode, nextDistro, persistedDistro } = input;

  // Stage preferences before enabling; only the final call should relaunch WSL with the complete selection.
  await bridge.setWslOnly(mode === "wsl-only");
  if (persistedDistro !== nextDistro) {
    await bridge.setWslDistro(nextDistro);
  }
  return await bridge.setWslBackendEnabled(true);
}

export function formatAccessTimestamp(value: string, timestampFormat: TimestampFormat): string {
  return formatDateTimeTimestamp(value, timestampFormat) || value;
}

function decodeSshUriUsername(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

export function parseManualDesktopSshTarget(
  input: {
    readonly host: string;
    readonly username: string;
    readonly port: string;
  },
  resolve: MessageResolver = mSource,
): DesktopSshEnvironmentTarget {
  const rawHost = input.host.trim();
  if (rawHost.length === 0) {
    throw new Error(resolve(msg("SSH host or alias is required.")));
  }

  // `ssh` also accepts its URI form, ssh://[user@]host[:port][/], with a percent-encoded user.
  const sshUri = /^ssh:\/\/(.*?)\/?$/iu.exec(rawHost);
  let hostname = sshUri ? sshUri[1]! : rawHost;
  let username = input.username.trim() || null;
  let port: number | null = null;

  const atIndex = hostname.lastIndexOf("@");
  if (atIndex > 0) {
    const inlineUsername = hostname.slice(0, atIndex).trim();
    hostname = hostname.slice(atIndex + 1).trim();
    if (!username && inlineUsername.length > 0) {
      username = sshUri ? decodeSshUriUsername(inlineUsername) : inlineUsername;
    }
  }

  const bracketedHostMatch = /^\[([^\]]+)\](?::(\d+))?$/u.exec(hostname);
  if (bracketedHostMatch) {
    hostname = bracketedHostMatch[1]!.trim();
    if (bracketedHostMatch[2]) {
      port = Number.parseInt(bracketedHostMatch[2], 10);
    }
  } else {
    const colonSegments = hostname.split(":");
    if (colonSegments.length === 2 && /^\d+$/u.test(colonSegments[1] ?? "")) {
      hostname = colonSegments[0]!.trim();
      port = Number.parseInt(colonSegments[1]!, 10);
    }
  }

  const rawPort = input.port.trim();
  if (rawPort.length > 0) {
    port = /^\d+$/u.test(rawPort) ? Number.parseInt(rawPort, 10) : Number.NaN;
  }

  if (hostname.length === 0) {
    throw new Error(resolve(msg("SSH host or alias is required.")));
  }

  if (port !== null && (!Number.isInteger(port) || port <= 0 || port > 65_535)) {
    throw new Error(resolve(msg("SSH port must be between 1 and 65535.")));
  }

  return {
    alias: hostname,
    hostname,
    username,
    port,
  };
}

export function parsePairingUrlFields(
  input: string,
): { readonly host: string; readonly pairingCode: string } | null {
  const trimmed = input.trim();
  if (!trimmed) return null;

  try {
    const urlLikeInput =
      /^[a-zA-Z][a-zA-Z\d+.-]*:\/\//u.test(trimmed) || trimmed.startsWith("//")
        ? trimmed
        : `https://${trimmed}`;
    const url = new URL(urlLikeInput, window.location.origin);
    const hostedPairingRequest = readHostedPairingRequest(url);
    if (hostedPairingRequest) {
      return {
        host: hostedPairingRequest.host,
        pairingCode: hostedPairingRequest.token,
      };
    }

    const pairingCode = getPairingTokenFromUrl(url);
    if (!pairingCode) return null;
    return {
      host: url.origin,
      pairingCode,
    };
  } catch {
    return null;
  }
}

export function parseRemotePairingFields(
  input: {
    readonly host: string;
    readonly pairingCode: string;
  },
  resolve: MessageResolver = mSource,
): {
  readonly host: string;
  readonly pairingCode: string;
} {
  const parsedPairingUrl = parsePairingUrlFields(input.host);
  if (parsedPairingUrl) return parsedPairingUrl;

  const host = input.host.trim();
  const pairingCode = input.pairingCode.trim();
  if (!host) {
    throw new Error(resolve(msg("Enter a backend host.")));
  }
  if (!pairingCode) {
    throw new Error(resolve(msg("Enter a pairing code.")));
  }
  return { host, pairingCode };
}

export function formatDesktopSshConnectionError(
  error: unknown,
  resolve: MessageResolver = mSource,
): string {
  const fallback = resolve(msg("Failed to connect SSH host."));
  const rawMessage =
    error instanceof Error ? (thrownErrorMessage(error, resolve) ?? error.message) : fallback;
  const withoutIpcPrefix = rawMessage.replace(
    /^Error invoking remote method 'desktop:ensure-ssh-environment':\s*/u,
    "",
  );
  const withoutTaggedErrorPrefix = withoutIpcPrefix.replace(/^Ssh[A-Za-z]+Error:\s*/u, "");
  return withoutTaggedErrorPrefix.trim() || fallback;
}

/** A loopback server advertises a direct endpoint only once its Tailscale Serve URL answers. */
export function isServerNetworkAccessible(input: {
  readonly authPolicy: ServerAuthPolicy | null;
  readonly directEndpoints: ReadonlyArray<ServerDirectEndpoint> | undefined;
}): boolean {
  if (input.authPolicy === "remote-reachable") return true;
  return (
    input.authPolicy === "loopback-browser" &&
    (input.directEndpoints ?? []).some((endpoint) => endpoint.kind !== "lan-tls") // Fork: LAN fallback pairs nothing
  );
}

/** How a T3 Connect device describes itself. It can say anything, so the code is what to trust. */
export function describeConnectDeviceClient(
  {
    client,
  }: {
    readonly client?: AuthClientMetadata | undefined;
  },
  resolve: MessageResolver = mSource,
): string {
  const bits = [client?.label, client?.os, client?.browser, client?.ipAddress].filter(
    (value): value is string => typeof value === "string" && value.length > 0,
  );
  return bits.length > 0 ? [...new Set(bits)].join(" · ") : resolve(msg("Unknown device"));
}
