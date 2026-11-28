import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import { msg } from "gt-i18n";
import type { MFunctionType } from "gt-i18n/types";

import { translatableDetail } from "../errors/translatable.ts";
import { environmentEndpointUrl } from "../environment/endpoint.ts";
import { ConnectionBlockedError, type ConnectionAttemptError } from "./model.ts";

const PROBE_TIMEOUT_MS = 5_000;
const PRIVATE_SUFFIXES = [".ts.net", ".local", ".lan", ".internal", ".home.arpa", ".localhost"];

/**
 * Only an https address on a public DNS name can sit behind Cloudflare Access. LAN and loopback
 * addresses, Tailscale names and IP literals never do, so they never get a sign-in prompt, and a
 * captive portal cannot fake a redirect for a public https name without breaking TLS.
 */
export function mayBeBehindAccessGate(httpBaseUrl: string): boolean {
  let url: URL;
  try {
    url = new URL(httpBaseUrl);
  } catch {
    return false;
  }
  const host = url.hostname.toLowerCase();
  if (url.protocol !== "https:" || !host.includes(".")) return false;
  if (host.startsWith("[") || /^\d{1,3}(\.\d{1,3}){3}$/.test(host)) return false;
  return !PRIVATE_SUFFIXES.some((suffix) => host.endsWith(suffix));
}

export interface GateProbeAnswer {
  /** 0 for a browser's opaque redirect, the answer to `redirect: "manual"`. */
  readonly status: number;
  /** The final URL, which differs from the request when the client followed a redirect. */
  readonly url: string;
  readonly contentType: string | null;
}

/**
 * The public `/.well-known/t3/environment` descriptor needs no sign-in and CMDeck answers it with
 * JSON, so a redirect, a 401, an Access URL or an HTML page there comes from a sign-in gate in front
 * of the server: Cloudflare Access redirects browsers to its login page and answers 401 to AJAX.
 */
export function isAccessGateAnswer(answer: GateProbeAnswer): boolean {
  if (answer.status === 0 || answer.status === 401 || (answer.status >= 300 && answer.status < 400))
    return true;
  try {
    if (new URL(answer.url).hostname.toLowerCase().endsWith(".cloudflareaccess.com")) return true;
  } catch {
    // An empty or opaque URL says nothing either way.
  }
  return answer.status === 200 && (answer.contentType ?? "").toLowerCase().includes("text/html");
}

const accessLoginRequiredError = (host: string) =>
  new ConnectionBlockedError({
    reason: "authentication",
    ...translatableDetail(
      msg("Sign in to Cloudflare Access for {host} again, then CMDeck reconnects.", { host }),
    ),
    // The sign-in happens in this device's browser; CMDeck on the host never saw the request.
    hop: "device",
    failureCause: "access_login",
  });

export const accessLoginHeadline = (host: string, resolve: MFunctionType) =>
  resolve(msg("Your Cloudflare Access sign-in for {host} has expired", { host }));

export const accessLoginSteps = (resolve: MFunctionType) => [
  resolve(
    msg(
      "Choose Sign in. Your browser opens the Cloudflare Access login page, then CMDeck reloads and reconnects.",
    ),
  ),
  resolve(msg("Until you sign in, CMDeck waits instead of retrying against the login page.")),
];

const probe = (httpBaseUrl: string) =>
  Effect.flatMap(HttpClient.HttpClient, (client) =>
    client.get(environmentEndpointUrl(httpBaseUrl, "/.well-known/t3/environment")),
  ).pipe(
    Effect.map((response) =>
      isAccessGateAnswer({
        status: response.status,
        url: response.url,
        contentType: response.headers["content-type"] ?? null,
      }),
    ),
    // A redirect is reported, not followed: it is how a login gate answers.
    Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual", cache: "no-store" }),
    Effect.timeoutOrElse({ duration: PROBE_TIMEOUT_MS, orElse: () => Effect.succeed(false) }),
    Effect.orElseSucceed(() => false),
  );

/**
 * After a failed connect that would retry, checks once whether an expired Cloudflare Access sign-in
 * caused it and, if so, fails with a blocked error so the supervisor waits for the user instead of
 * reconnecting in a loop the browser can never win.
 */
export const orAccessLoginRequired =
  (httpBaseUrl: string) =>
  (
    error: ConnectionAttemptError,
  ): Effect.Effect<never, ConnectionAttemptError, HttpClient.HttpClient> =>
    error._tag !== "ConnectionTransientError" ||
    (error.reason !== "network" && error.reason !== "remote-unavailable") ||
    !mayBeBehindAccessGate(httpBaseUrl)
      ? Effect.fail(error)
      : probe(httpBaseUrl).pipe(
          Effect.flatMap((gated) =>
            Effect.fail(gated ? accessLoginRequiredError(new URL(httpBaseUrl).host) : error),
          ),
        );
