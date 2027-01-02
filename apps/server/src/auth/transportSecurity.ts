import {
  REMOTE_TRANSPORT_NOT_ALLOWED_CODE,
  REMOTE_TRANSPORT_NOT_ALLOWED_MESSAGE,
} from "@t3tools/contracts/fork/transportPolicy";
import { GUEST_ROUTE_PREFIX } from "@t3tools/contracts/guestShare";
import type { RemoteTransportPolicy } from "@t3tools/contracts/settings";
import type * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Option from "effect/Option";

import { isLocalLoopbackHost, isTailscaleHost } from "@t3tools/shared/hostClassification";

/**
 * How a request reached this server. SSH port-forwards present as loopback
 * traffic, so they count as `loopback`; the client labels them separately.
 */
export type RequestTransportKind = "loopback" | "tailscale" | "tunnel" | "lan-or-proxy";

type Headers = HttpServerRequest.HttpServerRequest["headers"];

const header = (headers: Headers, name: string): string | undefined => {
  const value = headers[name];
  return typeof value === "string" ? value : undefined;
};

/** Cloudflare (`cf-*`) and Tailscale Funnel mark traffic that came in from the internet. */
const isTunnelHeader = (name: string): boolean =>
  name.startsWith("cf-") || name === "tailscale-funnel-request";

/** Any header a proxy adds about the hop it forwarded. */
const isForwardingHeader = (name: string): boolean =>
  isTunnelHeader(name) ||
  name.startsWith("x-forwarded-") ||
  name === "forwarded" ||
  name === "x-real-ip" ||
  name === "true-client-ip";

const stripAddress = (value: string): string =>
  value
    .trim()
    .replace(/^"|"$/g, "")
    .replace(/^\[([^\]]*)\](:\d+)?$/, "$1")
    .replace(/^(\d+\.\d+\.\d+\.\d+):\d+$/, "$1")
    .replace(/^::ffff:/i, "");

const lastListEntry = (value: string): string | undefined => {
  const entries = value.split(",");
  const last = entries[entries.length - 1]?.trim();
  return last ? last : undefined;
};

/** `Forwarded: for=1.2.3.4, for="[::1]"` (RFC 7239): the right-most `for=`. */
const lastForwardedFor = (value: string): string | undefined => {
  const last = lastListEntry(value);
  const match = last
    ?.split(";")
    .map((pair) => pair.trim())
    .find((pair) => pair.toLowerCase().startsWith("for="));
  return match?.slice(4);
};

/**
 * The client addresses a loopback proxy reported for the hop it accepted. Each
 * header's right-most entry is the one the nearest proxy appended; entries to
 * its left came from the remote client and are never trusted.
 */
const proxiedClientAddresses = (headers: Headers): ReadonlyArray<string | undefined> => {
  const reported: Array<string | undefined> = [];
  const xff = header(headers, "x-forwarded-for");
  if (xff !== undefined) reported.push(lastListEntry(xff));
  const forwarded = header(headers, "forwarded");
  if (forwarded !== undefined) reported.push(lastForwardedFor(forwarded));
  const realIp = header(headers, "x-real-ip");
  if (realIp !== undefined) reported.push(realIp);
  const trueClientIp = header(headers, "true-client-ip");
  if (trueClientIp !== undefined) reported.push(trueClientIp);
  return reported.map((address) => (address === undefined ? undefined : stripAddress(address)));
};

/**
 * Fails closed: forwarding headers count only from a loopback peer, only their right-most entry,
 * and a proxied loopback request is never plain `loopback`. Limitation: a local forwarder that
 * adds no headers (socat, `ssh -R`) looks local and passes the remote client's headers through.
 */
export const classifyRequestTransport = (
  request: Pick<HttpServerRequest.HttpServerRequest, "remoteAddress" | "headers">,
): RequestTransportKind => {
  const headers = request.headers;
  const names = Object.keys(headers).map((name) => name.toLowerCase());
  if (names.some(isTunnelHeader)) return "tunnel";
  const proxied = names.some(isForwardingHeader);
  const peer = Option.getOrUndefined(request.remoteAddress);
  if (peer === undefined) return "lan-or-proxy";
  const normalizedPeer = stripAddress(peer);
  if (isLocalLoopbackHost(normalizedPeer)) {
    if (!proxied) return "loopback";
    const reported = proxiedClientAddresses(headers);
    return reported.length > 0 &&
      reported.every((address) => address !== undefined && isTailscaleHost(address))
      ? "tailscale"
      : "lan-or-proxy";
  }
  if (!proxied && isTailscaleHost(normalizedPeer)) return "tailscale";
  return "lan-or-proxy";
};

/** Transports a `private-e2ee-only` server answers. */
export const isPrivateTransport = (kind: RequestTransportKind): boolean =>
  kind === "loopback" || kind === "tailscale";

export const transportAllowedByPolicy = (
  kind: RequestTransportKind,
  policy: RemoteTransportPolicy,
): boolean => policy === "any" || isPrivateTransport(kind);

const WEBHOOK_ROUTE_PREFIX = "/api/hooks";

/**
 * Explicit minimal allowlist for routes designed to receive unauthenticated external callbacks or
 * guest-share traffic even while `remoteTransportPolicy: "private-e2ee-only"` is active.
 * Rejects percent-encoded path separators or dot segments before normalization so traversal cannot
 * smuggle another route past the middleware.
 */
export const isTransportPolicyExemptPath = (rawUrl: string): boolean => {
  const rawPath = rawUrl.split("?", 1)[0] ?? "";
  if (/(?:%2e|%2f|\\)/i.test(rawPath)) return false;
  let pathname: string;
  try {
    pathname = new URL(rawPath, "http://localhost").pathname;
  } catch {
    return false;
  }
  return (
    pathname.startsWith(`${WEBHOOK_ROUTE_PREFIX}/`) ||
    pathname.startsWith(`${GUEST_ROUTE_PREFIX}/`)
  );
};

export const remoteTransportRefusedResponse = (transport: RequestTransportKind) =>
  HttpServerResponse.jsonUnsafe(
    {
      _tag: "EnvironmentRemoteTransportNotAllowedError",
      code: REMOTE_TRANSPORT_NOT_ALLOWED_CODE,
      message: REMOTE_TRANSPORT_NOT_ALLOWED_MESSAGE,
      transport,
    },
    { status: 403, headers: { "cache-control": "no-store" } },
  );
